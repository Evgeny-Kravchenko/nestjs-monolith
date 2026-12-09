import {
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { FindOneOptions, QueryFailedError } from 'typeorm';

import { CLOCK } from '@/core/clock/clock';
import { ConfigService } from '@/core/config/config.service';
import { MailService } from '@/core/mail/mail.service';
import { MailDeliveryError, OutgoingMail } from '@/core/mail/mail.types';
import { UserStatus } from '@/modules/users/user-status.enum';
import { UsersService } from '@/modules/users/users.service';
import { UserCredentials, UserStatusView } from '@/modules/users/users.types';

import { FixedClock } from '../../../../test/support/fixed-clock';
import { EmailPseudonymizer } from '../crypto/email-pseudonymizer';
import { PasswordHasher } from '../crypto/password-hasher';
import { LOGIN_SECRET_HASHER, SecretHasher } from '../crypto/secret-hasher';
import { TokenService } from '../tokens/token.service';
import { LoginChallenge } from './entities/login-challenge.entity';
import { LoginChallengeConsumedReason } from './login-challenge-consumed-reason.enum';
import { LoginFailureLimiter } from './login-failure-limiter';
import { LoginMethod } from './login-method.enum';
import { LoginService } from './login.service';

// The transaction itself is covered by the e2e suite against real Postgres
jest.mock('typeorm-transactional', () => ({
  ...jest.requireActual<object>('typeorm-transactional'),
  Transactional: () => () => undefined,
}));

class FakeLoginChallengeRepository {
  readonly rows = new Map<string, LoginChallenge>();
  private inserted = 0;

  create = jest.fn((data: Partial<LoginChallenge>) =>
    Object.assign(new LoginChallenge(), data),
  );

  save = jest.fn((challenge: LoginChallenge) => {
    const row = this.copy(challenge);
    // Insertion order stands in for created_at, which Postgres fills in
    row.createdAt ??= new Date(Date.UTC(2026, 0, 1) + this.inserted++);
    this.rows.set(row.id, row);
    return Promise.resolve(this.copy(row));
  });

  findOne = jest.fn((options: FindOneOptions<LoginChallenge>) => {
    const where = Object.entries(options.where as object);
    const [row] = [...this.rows.values()]
      .filter((candidate) =>
        where.every(
          ([key, value]) => candidate[key as keyof LoginChallenge] === value,
        ),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return Promise.resolve(row ? this.copy(row) : null);
  });

  update = jest.fn(
    (criteria: { id: string }, patch: Partial<LoginChallenge>) => {
      const row = this.rows.get(criteria.id);
      if (row) {
        Object.assign(row, patch);
      }
      return Promise.resolve({ affected: row ? 1 : 0 });
    },
  );

  forUser(userId: string): LoginChallenge[] {
    return [...this.rows.values()].filter((row) => row.userId === userId);
  }

  private copy(challenge: LoginChallenge): LoginChallenge {
    return Object.assign(new LoginChallenge(), challenge);
  }
}

describe('LoginService', () => {
  const email = 'user@example.com';
  const password = 'correct horse';
  const userId = '7d3f6c2a-1b4e-4f5a-9c8d-0e1f2a3b4c5d';
  const userHash = '$argon2id$user-hash';
  const dummyHash = '$argon2id$dummy-hash';
  const pseudonym = '0123456789abcdef';
  const clientIp = '203.0.113.7';
  const pair = { accessToken: 'access.jwt', refreshToken: 'refresh.jwt' };
  const code = '000042';
  const startedAt = new Date('2026-12-01T10:00:00.000Z');
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  let users: {
    findCredentialsByEmail: jest.Mock;
    lockById: jest.Mock;
    findById: jest.Mock;
  };
  let failureLimiter: { check: jest.Mock; record: jest.Mock };
  let passwordHasher: { hash: jest.Mock; verify: jest.Mock };
  let tokens: { issuePair: jest.Mock };
  let pseudonymizer: { pseudonym: jest.Mock };
  let secretHasher: SecretHasher;
  let mailService: { send: jest.Mock<Promise<void>, [OutgoingMail]> };
  let challenges: FakeLoginChallengeRepository;
  let clock: FixedClock;
  let env: Record<string, unknown>;
  let service: LoginService;
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  const credentials = (status: UserStatus): UserCredentials => ({
    id: userId,
    status,
    passwordHash: userHash,
  });

  const loggedLines = (): string =>
    [logSpy, warnSpy, errorSpy]
      .flatMap((spy) => spy.mock.calls as unknown[][])
      .map((args) => JSON.stringify(args))
      .join('\n');

  const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('Expected the promise to reject');
  };

  const expectHttpError = (
    error: unknown,
    status: number,
  ): Record<string, unknown> => {
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(status);
    return (error as HttpException).getResponse() as Record<string, unknown>;
  };

  beforeEach(async () => {
    users = {
      findCredentialsByEmail: jest.fn(),
      lockById: jest.fn(),
      findById: jest.fn(),
    };
    failureLimiter = {
      check: jest.fn().mockReturnValue({ blocked: false }),
      record: jest.fn(),
    };
    passwordHasher = {
      hash: jest.fn().mockResolvedValue(dummyHash),
      verify: jest.fn(),
    };
    tokens = { issuePair: jest.fn().mockResolvedValue(pair) };
    pseudonymizer = { pseudonym: jest.fn().mockReturnValue(pseudonym) };
    secretHasher = new SecretHasher('test-login-key-test-login-key-0000');
    mailService = {
      send: jest
        .fn<Promise<void>, [OutgoingMail]>()
        .mockResolvedValue(undefined),
    };
    challenges = new FakeLoginChallengeRepository();
    clock = new FixedClock(startedAt);
    env = { LOGIN_EMAIL_CONFIRMATION_ENABLED: false };

    const moduleRef = await Test.createTestingModule({
      providers: [
        LoginService,
        { provide: UsersService, useValue: users },
        { provide: PasswordHasher, useValue: passwordHasher },
        { provide: TokenService, useValue: tokens },
        { provide: EmailPseudonymizer, useValue: pseudonymizer },
        { provide: LOGIN_SECRET_HASHER, useValue: secretHasher },
        { provide: MailService, useValue: mailService },
        {
          provide: getRepositoryToken(LoginChallenge),
          useValue: challenges,
        },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => env[key] },
        },
        { provide: CLOCK, useValue: clock },
        { provide: LoginFailureLimiter, useValue: failureLimiter },
      ],
    }).compile();

    service = moduleRef.get(LoginService);
    await service.onModuleInit();

    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('sign-in with confirmation disabled', () => {
    it('should create the dummy hash once from random input at startup', () => {
      expect(passwordHasher.hash).toHaveBeenCalledTimes(1);
      const [input] = passwordHasher.hash.mock.calls[0] as [string];
      expect(input).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('should sign an active user in with a token pair', async () => {
      users.findCredentialsByEmail.mockResolvedValue(
        credentials(UserStatus.Active),
      );
      passwordHasher.verify.mockResolvedValue(true);

      await expect(
        service.login({ email, password }, clientIp),
      ).resolves.toEqual({ kind: 'signed_in', pair });
      expect(users.findCredentialsByEmail).toHaveBeenCalledWith(email);
      expect(passwordHasher.verify).toHaveBeenCalledWith(userHash, password);
      expect(tokens.issuePair).toHaveBeenCalledWith(userId);
    });

    it('should still verify against the dummy hash for an unknown email', async () => {
      users.findCredentialsByEmail.mockResolvedValue(null);
      passwordHasher.verify.mockResolvedValue(false);

      const error = await rejection(
        service.login({ email, password }, clientIp),
      );

      expect(passwordHasher.verify).toHaveBeenCalledTimes(1);
      expect(passwordHasher.verify).toHaveBeenCalledWith(dummyHash, password);
      expect(error).toBeInstanceOf(HttpException);
      expect(tokens.issuePair).not.toHaveBeenCalled();
    });

    it('should answer the same neutral 401 for every rejected sign-in', async () => {
      const cases: Array<() => void> = [
        () => users.findCredentialsByEmail.mockResolvedValue(null),
        () => {
          users.findCredentialsByEmail.mockResolvedValue(
            credentials(UserStatus.Active),
          );
          passwordHasher.verify.mockResolvedValue(false);
        },
        ...[
          UserStatus.Pending,
          UserStatus.Blocked,
          UserStatus.Deleting,
          UserStatus.Deleted,
        ].map((status) => () => {
          users.findCredentialsByEmail.mockResolvedValue(credentials(status));
          passwordHasher.verify.mockResolvedValue(true);
        }),
      ];

      for (const arrange of cases) {
        passwordHasher.verify.mockResolvedValue(false);
        arrange();

        const error = await rejection(
          service.login({ email, password }, clientIp),
        );

        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(401);
        expect((error as HttpException).getResponse()).toStrictEqual({
          statusCode: 401,
          error: 'Unauthorized',
          code: 'invalid_credentials',
          message: 'Invalid email or password',
        });
      }
      expect(tokens.issuePair).not.toHaveBeenCalled();
    });

    it('should answer 503 and log the signing dependency when token signing fails', async () => {
      users.findCredentialsByEmail.mockResolvedValue(
        credentials(UserStatus.Active),
      );
      passwordHasher.verify.mockResolvedValue(true);
      tokens.issuePair.mockRejectedValue(new Error('signing broke'));

      await expect(
        service.login({ email, password }, clientIp),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(loggedLines()).toContain(
        JSON.stringify({
          event: 'dependency.unavailable',
          dependency: 'signing',
        }),
      );
    });

    it('should answer 503 and log the database dependency when the user lookup fails', async () => {
      users.findCredentialsByEmail.mockRejectedValue(
        new Error('connection refused'),
      );

      await expect(
        service.login({ email, password }, clientIp),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(passwordHasher.verify).not.toHaveBeenCalled();
      expect(loggedLines()).toContain(
        JSON.stringify({
          event: 'dependency.unavailable',
          dependency: 'database',
        }),
      );
    });

    it('should log login.success with the user id only', async () => {
      users.findCredentialsByEmail.mockResolvedValue(
        credentials(UserStatus.Active),
      );
      passwordHasher.verify.mockResolvedValue(true);

      await service.login({ email, password }, clientIp);

      expect(logSpy).toHaveBeenCalledWith({ event: 'login.success', userId });
      expect(loggedLines()).not.toContain(email);
    });

    it('should log login.failed with the pseudonym for known and unknown emails alike', async () => {
      users.findCredentialsByEmail.mockResolvedValueOnce(null);
      passwordHasher.verify.mockResolvedValue(false);
      await rejection(service.login({ email, password }, clientIp));

      users.findCredentialsByEmail.mockResolvedValueOnce(
        credentials(UserStatus.Active),
      );
      await rejection(service.login({ email, password }, clientIp));

      const failure = {
        event: 'login.failed',
        reason: 'credentials',
        subject: pseudonym,
      };
      expect(warnSpy).toHaveBeenNthCalledWith(1, failure);
      expect(warnSpy).toHaveBeenNthCalledWith(2, failure);
      expect(pseudonymizer.pseudonym).toHaveBeenCalledWith(email);
      expect(loggedLines()).not.toContain(email);
      expect(loggedLines()).not.toContain(password);
    });
  });

  describe('sign-in with code confirmation', () => {
    const lockedUser = (status: UserStatus): UserStatusView => ({
      id: userId,
      status,
    });

    const signIn = () => service.login({ email, password }, clientIp);

    const seedLatest = (
      overrides: Partial<LoginChallenge>,
    ): Promise<LoginChallenge> =>
      challenges.save(
        Object.assign(new LoginChallenge(), {
          id: '11111111-2222-4333-8444-555555555555',
          userId,
          method: LoginMethod.Otp,
          secretHash: 'a'.repeat(64),
          lastSentAt: clock.now(),
          attempts: 0,
          consumedAt: null,
          consumedReason: null,
          ...overrides,
        }),
      );

    beforeEach(() => {
      env.LOGIN_EMAIL_CONFIRMATION_ENABLED = 'true';
      env.LOGIN_EMAIL_CONFIRMATION_METHOD = 'otp';
      users.findCredentialsByEmail.mockResolvedValue(
        credentials(UserStatus.Active),
      );
      passwordHasher.verify.mockResolvedValue(true);
      users.lockById.mockResolvedValue(lockedUser(UserStatus.Active));
      jest.spyOn(secretHasher, 'generateCode').mockReturnValue(code);
    });

    it('should open an attempt, email the code, and return the confirmation fields', async () => {
      const result = await signIn();

      const [attempt] = challenges.forUser(userId);
      expect(result).toStrictEqual({
        kind: 'confirmation_required',
        confirmationRequired: true,
        method: LoginMethod.Otp,
        attemptId: attempt.id,
        expiresInSeconds: 600,
        resendAfterSeconds: 60,
      });
      expect(attempt.id).toMatch(uuid);
      expect(attempt).toMatchObject({
        method: LoginMethod.Otp,
        lastSentAt: startedAt,
        attempts: 0,
        consumedAt: null,
        consumedReason: null,
      });
      expect(attempt.secretHash).toBe(
        secretHasher.digestCode(attempt.id, code),
      );
      expect(attempt.secretHash).toMatch(/^[0-9a-f]{64}$/);
      expect(tokens.issuePair).not.toHaveBeenCalled();

      expect(mailService.send).toHaveBeenCalledTimes(1);
      const [mail] = mailService.send.mock.calls[0];
      expect(mail.to).toBe(email);
      expect(mail.text).toContain(code);
    });

    it('should lock the user before reading the latest attempt', async () => {
      await signIn();

      expect(users.lockById).toHaveBeenCalledWith(userId);
      expect(users.lockById.mock.invocationCallOrder[0]).toBeLessThan(
        challenges.findOne.mock.invocationCallOrder[0],
      );
      expect(challenges.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId },
          order: { createdAt: 'DESC' },
          lock: { mode: 'pessimistic_write' },
        }),
      );
    });

    it('should log challenge.created with the user, attempt, and method only', async () => {
      await signIn();

      const [attempt] = challenges.forUser(userId);
      expect(logSpy).toHaveBeenCalledWith({
        event: 'challenge.created',
        userId,
        attemptId: attempt.id,
        method: LoginMethod.Otp,
      });
      expect(loggedLines()).not.toContain(email);
      expect(loggedLines()).not.toContain(code);
      expect(loggedLines()).not.toContain(attempt.secretHash);
    });

    it.each([
      ['unconsumed', null],
      ['exhausted', LoginChallengeConsumedReason.AttemptsExhausted],
    ])(
      'should answer 429 with the remaining wait while the latest %s attempt is under 60 s old',
      async (_case, consumedReason) => {
        await seedLatest({
          consumedReason,
          consumedAt: consumedReason ? clock.now() : null,
          attempts: consumedReason ? 5 : 0,
        });
        clock.advance(59_000);

        const body = expectHttpError(await rejection(signIn()), 429);

        expect(body).toMatchObject({ retryAfterSeconds: 1 });
        expect(challenges.rows.size).toBe(1);
        expect(mailService.send).not.toHaveBeenCalled();
      },
    );

    it('should replace the latest unconsumed attempt once 60 s have passed', async () => {
      const previous = await seedLatest({});
      clock.advance(60_000);

      const result = await signIn();

      expect(challenges.rows.get(previous.id)).toMatchObject({
        consumedReason: LoginChallengeConsumedReason.Replaced,
        consumedAt: clock.now(),
      });
      const live = challenges
        .forUser(userId)
        .filter((row) => row.consumedAt === null);
      expect(live).toHaveLength(1);
      expect(result).toMatchObject({ attemptId: live[0].id });
      expect(mailService.send).toHaveBeenCalledTimes(1);
    });

    it('should not pause after a confirmed attempt', async () => {
      await seedLatest({
        consumedAt: clock.now(),
        consumedReason: LoginChallengeConsumedReason.Confirmed,
      });
      clock.advance(5_000);

      await expect(signIn()).resolves.toMatchObject({
        kind: 'confirmation_required',
      });
      expect(challenges.rows.size).toBe(2);
    });

    it.each([
      ['turned blocked', UserStatus.Blocked],
      ['deleted', null],
    ])(
      'should answer the neutral 401 with no attempt and no mail when the user was %s under the lock',
      async (_case, status) => {
        users.lockById.mockResolvedValue(status ? lockedUser(status) : null);

        const body = expectHttpError(await rejection(signIn()), 401);

        expect(body).toStrictEqual({
          statusCode: 401,
          error: 'Unauthorized',
          code: 'invalid_credentials',
          message: 'Invalid email or password',
        });
        expect(challenges.save).not.toHaveBeenCalled();
        expect(mailService.send).not.toHaveBeenCalled();
      },
    );

    it('should keep the attempt and answer 503 with the attempt fields when the mail fails', async () => {
      mailService.send.mockRejectedValue(new MailDeliveryError());

      const body = expectHttpError(await rejection(signIn()), 503);

      const [attempt] = challenges.forUser(userId);
      expect(body).toStrictEqual({
        statusCode: 503,
        error: 'Service Unavailable',
        message: expect.any(String) as string,
        confirmationRequired: true,
        method: LoginMethod.Otp,
        attemptId: attempt.id,
        retryAfterSeconds: 60,
      });
      expect(attempt).toMatchObject({
        lastSentAt: startedAt,
        consumedAt: null,
      });
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'challenge.mail_failed',
        userId,
        attemptId: attempt.id,
        method: LoginMethod.Otp,
      });
    });

    it('should answer 503 for the database and send no mail when the attempt cannot be saved', async () => {
      challenges.save.mockRejectedValueOnce(new Error('connection lost'));

      await expect(signIn()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(mailService.send).not.toHaveBeenCalled();
      expect(loggedLines()).toContain(
        JSON.stringify({
          event: 'dependency.unavailable',
          dependency: 'database',
        }),
      );
    });

    it('should retry once when a racing sign-in already inserted the live attempt', async () => {
      challenges.save.mockRejectedValueOnce(
        new QueryFailedError('INSERT', [], {
          code: '23505',
          constraint: 'UQ_login_challenges_user_id_unconsumed',
        } as unknown as Error),
      );

      await expect(signIn()).resolves.toMatchObject({
        kind: 'confirmation_required',
      });
      expect(users.lockById).toHaveBeenCalledTimes(2);
      expect(challenges.rows.size).toBe(1);
    });
  });

  describe('code confirmation', () => {
    const attemptId = '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f';
    const invalidBody = {
      statusCode: 400,
      error: 'Bad Request',
      message: 'Invalid or expired sign-in code',
    };
    const logged = { userId, attemptId, method: LoginMethod.Otp };

    const seed = (overrides: Partial<LoginChallenge> = {}): void => {
      void challenges.save(
        Object.assign(new LoginChallenge(), {
          id: attemptId,
          userId,
          method: LoginMethod.Otp,
          secretHash: secretHasher.digestCode(attemptId, code),
          lastSentAt: clock.now(),
          attempts: 0,
          consumedAt: null,
          consumedReason: null,
          ...overrides,
        }),
      );
    };

    const confirm = (entered: string, id = attemptId) =>
      service.confirm({ attemptId: id, code: entered });

    const row = (): LoginChallenge => challenges.rows.get(attemptId)!;

    beforeEach(() => {
      users.lockById.mockResolvedValue({
        id: userId,
        status: UserStatus.Active,
      });
    });

    it('should issue the pair and consume the attempt as confirmed for the right code', async () => {
      seed();
      clock.advance(30_000);

      await expect(confirm(code)).resolves.toEqual(pair);

      expect(tokens.issuePair).toHaveBeenCalledWith(userId);
      expect(row()).toMatchObject({
        consumedReason: LoginChallengeConsumedReason.Confirmed,
        consumedAt: clock.now(),
      });
      expect(logSpy).toHaveBeenCalledWith({
        event: 'challenge.confirmed',
        ...logged,
      });
    });

    it('should lock the user before the attempt', async () => {
      seed();

      await confirm(code);

      const attemptLock = challenges.findOne.mock.calls.findIndex(
        ([options]) => options.lock !== undefined,
      );
      expect(challenges.findOne.mock.calls[attemptLock][0]).toMatchObject({
        where: { id: attemptId },
        lock: { mode: 'pessimistic_write' },
      });
      expect(users.lockById.mock.invocationCallOrder[0]).toBeLessThan(
        challenges.findOne.mock.invocationCallOrder[attemptLock],
      );
    });

    it('should answer the same 400 for an unknown, used, or replaced attempt and a wrong code', async () => {
      const bodies: unknown[] = [];

      bodies.push(expectHttpError(await rejection(confirm(code)), 400));

      seed({
        consumedAt: clock.now(),
        consumedReason: LoginChallengeConsumedReason.Confirmed,
      });
      bodies.push(expectHttpError(await rejection(confirm(code)), 400));

      seed({
        consumedAt: clock.now(),
        consumedReason: LoginChallengeConsumedReason.Replaced,
      });
      bodies.push(expectHttpError(await rejection(confirm(code)), 400));

      seed({
        consumedAt: clock.now(),
        consumedReason: LoginChallengeConsumedReason.UserInactive,
      });
      bodies.push(expectHttpError(await rejection(confirm(code)), 400));

      seed();
      bodies.push(expectHttpError(await rejection(confirm('999999')), 400));

      for (const body of bodies) {
        expect(body).toStrictEqual(invalidBody);
      }
      expect(tokens.issuePair).not.toHaveBeenCalled();
    });

    it('should answer 400 for a second use of a confirmed code', async () => {
      seed();
      await confirm(code);

      expectHttpError(await rejection(confirm(code)), 400);
      expect(tokens.issuePair).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a wrong six-digit code', '999999'],
      ['a code that is not six digits', '42'],
    ])('should count %s as one wrong entry', async (_case, entered) => {
      seed();

      expectHttpError(await rejection(confirm(entered)), 400);

      expect(row()).toMatchObject({ attempts: 1, consumedAt: null });
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'challenge.wrong_code',
        ...logged,
      });
    });

    it('should accept the right code as the fifth entry', async () => {
      seed({ attempts: 4 });

      await expect(confirm(code)).resolves.toEqual(pair);
      expect(row().consumedReason).toBe(LoginChallengeConsumedReason.Confirmed);
    });

    it('should exhaust the attempt on the fifth wrong entry, then answer 429 even for the right code', async () => {
      seed({ attempts: 4 });

      expect(
        expectHttpError(await rejection(confirm('999999')), 400),
      ).toStrictEqual(invalidBody);
      expect(row()).toMatchObject({
        attempts: 5,
        consumedAt: clock.now(),
        consumedReason: LoginChallengeConsumedReason.AttemptsExhausted,
      });
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'challenge.exhausted',
        ...logged,
      });

      const body = expectHttpError(await rejection(confirm(code)), 429);
      expect(body).not.toHaveProperty('retryAfterSeconds');
      expect(row().attempts).toBe(5);
      expect(tokens.issuePair).not.toHaveBeenCalled();
    });

    it('should accept the right code until the tenth minute ends', async () => {
      seed();
      clock.advance(599_999);

      await expect(confirm(code)).resolves.toEqual(pair);
    });

    it('should answer 400 without counting the entry once the attempt expired', async () => {
      seed({ attempts: 2 });
      clock.advance(600_000);

      expect(
        expectHttpError(await rejection(confirm(code)), 400),
      ).toStrictEqual(invalidBody);
      expect(row()).toMatchObject({ attempts: 2, consumedAt: null });
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'challenge.expired',
        ...logged,
      });
      expect(tokens.issuePair).not.toHaveBeenCalled();
    });

    it.each([
      ['turned blocked', { id: userId, status: UserStatus.Blocked }],
      ['missing', null],
    ])(
      'should consume the attempt as user_inactive and answer 401 when the user is %s',
      async (_case, locked) => {
        seed();
        users.lockById.mockResolvedValue(locked);

        const body = expectHttpError(await rejection(confirm(code)), 401);

        expect(body).toStrictEqual({
          statusCode: 401,
          error: 'Unauthorized',
          code: 'invalid_credentials',
          message: 'Invalid email or password',
        });
        expect(row()).toMatchObject({
          consumedAt: clock.now(),
          consumedReason: LoginChallengeConsumedReason.UserInactive,
        });
        expect(tokens.issuePair).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith({
          event: 'challenge.user_inactive',
          ...logged,
        });
      },
    );

    it('should answer 503 and leave the attempt confirmable when signing fails', async () => {
      seed();
      tokens.issuePair.mockRejectedValue(new Error('signing broke'));

      await expect(confirm(code)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(row()).toMatchObject({ consumedAt: null, attempts: 0 });
      expect(loggedLines()).toContain(
        JSON.stringify({
          event: 'dependency.unavailable',
          dependency: 'signing',
        }),
      );
    });

    it('should answer 503 and leave the attempt unconsumed when the confirm transaction fails', async () => {
      seed();
      challenges.update.mockRejectedValueOnce(new Error('commit failed'));

      await expect(confirm(code)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(row().consumedAt).toBeNull();
      expect(loggedLines()).toContain(
        JSON.stringify({
          event: 'dependency.unavailable',
          dependency: 'database',
        }),
      );
    });

    it('should never log the code or the stored digest', async () => {
      seed();
      await rejection(confirm('123456'));
      await confirm(code);

      expect(loggedLines()).not.toContain(code);
      expect(loggedLines()).not.toContain('123456');
      expect(loggedLines()).not.toContain(
        secretHasher.digestCode(attemptId, code),
      );
    });
  });

  describe('failure limiter', () => {
    const limiterKey = `${pseudonym}:${clientIp}`;

    it('should answer 429 before any credential check while the email and IP are blocked', async () => {
      failureLimiter.check.mockReturnValue({
        blocked: true,
        retryAfterSeconds: 120,
      });

      const body = expectHttpError(
        await rejection(service.login({ email, password }, clientIp, 'req-1')),
        429,
      );

      expect(body).toStrictEqual({
        statusCode: 429,
        error: 'Too Many Requests',
        message: 'Too many failed sign-in attempts',
        retryAfterSeconds: 120,
      });
      expect(failureLimiter.check).toHaveBeenCalledWith(limiterKey);
      expect(users.findCredentialsByEmail).not.toHaveBeenCalled();
      expect(passwordHasher.verify).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'rate_limit.hit',
        limiter: 'email_ip',
        subject: pseudonym,
        requestId: 'req-1',
      });
      expect(loggedLines()).not.toContain(clientIp);
    });

    it('should record every neutral 401 under the pseudonym and IP', async () => {
      users.findCredentialsByEmail.mockResolvedValueOnce(null);
      passwordHasher.verify.mockResolvedValue(false);
      await rejection(service.login({ email, password }, clientIp));

      users.findCredentialsByEmail.mockResolvedValueOnce(
        credentials(UserStatus.Blocked),
      );
      passwordHasher.verify.mockResolvedValue(true);
      await rejection(service.login({ email, password }, clientIp));

      expect(failureLimiter.record).toHaveBeenCalledTimes(2);
      expect(failureLimiter.record).toHaveBeenCalledWith(limiterKey);
    });

    it('should record a user turned non-active under the confirmation lock', async () => {
      env.LOGIN_EMAIL_CONFIRMATION_ENABLED = 'true';
      users.findCredentialsByEmail.mockResolvedValue(
        credentials(UserStatus.Active),
      );
      passwordHasher.verify.mockResolvedValue(true);
      users.lockById.mockResolvedValue({
        id: userId,
        status: UserStatus.Blocked,
      });

      expectHttpError(
        await rejection(service.login({ email, password }, clientIp)),
        401,
      );
      expect(failureLimiter.record).toHaveBeenCalledWith(limiterKey);
    });

    it('should record nothing for a successful sign-in', async () => {
      users.findCredentialsByEmail.mockResolvedValue(
        credentials(UserStatus.Active),
      );
      passwordHasher.verify.mockResolvedValue(true);

      await service.login({ email, password }, clientIp);

      expect(failureLimiter.record).not.toHaveBeenCalled();
    });
  });

  describe('resend', () => {
    const attemptId = '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f';
    const oldCode = '111111';
    const newCode = '222222';
    const logged = { userId, attemptId, method: LoginMethod.Otp };

    const seed = (overrides: Partial<LoginChallenge> = {}): void => {
      void challenges.save(
        Object.assign(new LoginChallenge(), {
          id: attemptId,
          userId,
          method: LoginMethod.Otp,
          secretHash: secretHasher.digestCode(attemptId, oldCode),
          lastSentAt: clock.now(),
          attempts: 3,
          consumedAt: null,
          consumedReason: null,
          ...overrides,
        }),
      );
    };

    const resend = (id = attemptId) =>
      service.resend({ attemptId: id }, 'req-1');

    const row = (): LoginChallenge => challenges.rows.get(attemptId)!;

    beforeEach(() => {
      users.lockById.mockResolvedValue({
        id: userId,
        status: UserStatus.Active,
      });
      users.findById.mockResolvedValue({
        id: userId,
        email,
        status: UserStatus.Active,
      });
      jest.spyOn(secretHasher, 'generateCode').mockReturnValue(newCode);
    });

    it('should answer 429 with the remaining wait under 60 s', async () => {
      seed();
      clock.advance(59_000);

      const body = expectHttpError(await rejection(resend()), 429);

      expect(body).toMatchObject({ retryAfterSeconds: 1 });
      expect(row().secretHash).toBe(
        secretHasher.digestCode(attemptId, oldCode),
      );
      expect(mailService.send).not.toHaveBeenCalled();
    });

    it.each([
      ['a live attempt', 60_000],
      ['an expired attempt', 11 * 60_000],
    ])(
      'should issue a new code for %s once the pause is over',
      async (_case, elapsed) => {
        seed();
        clock.advance(elapsed);

        const result = await resend();

        expect(result).toStrictEqual({
          method: LoginMethod.Otp,
          attemptId,
          expiresInSeconds: 600,
          resendAfterSeconds: 60,
        });
        expect(row()).toMatchObject({
          secretHash: secretHasher.digestCode(attemptId, newCode),
          lastSentAt: clock.now(),
          attempts: 0,
          method: LoginMethod.Otp,
          consumedAt: null,
        });
        expect(mailService.send).toHaveBeenCalledTimes(1);
        const [mail] = mailService.send.mock.calls[0];
        expect(mail.to).toBe(email);
        expect(mail.text).toContain(newCode);
        expect(logSpy).toHaveBeenCalledWith({
          event: 'challenge.resent',
          ...logged,
          requestId: 'req-1',
        });
      },
    );

    it('should lock the user before the attempt', async () => {
      seed();
      clock.advance(60_000);

      await resend();

      const attemptLock = challenges.findOne.mock.calls.findIndex(
        ([options]) => options.lock !== undefined,
      );
      expect(users.lockById.mock.invocationCallOrder[0]).toBeLessThan(
        challenges.findOne.mock.invocationCallOrder[attemptLock],
      );
    });

    it.each([
      ['unknown', null],
      ['confirmed', LoginChallengeConsumedReason.Confirmed],
      ['replaced', LoginChallengeConsumedReason.Replaced],
      ['user_inactive', LoginChallengeConsumedReason.UserInactive],
    ])('should answer 400 for an %s attempt', async (_case, reason) => {
      if (reason) {
        seed({ consumedAt: clock.now(), consumedReason: reason });
      }
      clock.advance(60_000);

      const body = expectHttpError(await rejection(resend()), 400);

      expect(body).toStrictEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'No open sign-in attempt to resend',
      });
      expect(mailService.send).not.toHaveBeenCalled();
    });

    it('should answer 429 without retryAfterSeconds for an exhausted attempt', async () => {
      seed({
        attempts: 5,
        consumedAt: clock.now(),
        consumedReason: LoginChallengeConsumedReason.AttemptsExhausted,
      });
      clock.advance(60_000);

      const body = expectHttpError(await rejection(resend()), 429);

      expect(body).not.toHaveProperty('retryAfterSeconds');
      expect(mailService.send).not.toHaveBeenCalled();
    });

    it('should consume the attempt as user_inactive and answer 400 for a non-active user', async () => {
      seed();
      clock.advance(60_000);
      users.lockById.mockResolvedValue({
        id: userId,
        status: UserStatus.Deleting,
      });

      expectHttpError(await rejection(resend()), 400);

      expect(row()).toMatchObject({
        consumedAt: clock.now(),
        consumedReason: LoginChallengeConsumedReason.UserInactive,
      });
      expect(mailService.send).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'challenge.user_inactive',
        ...logged,
        requestId: 'req-1',
      });
    });

    it('should keep the new code and answer 503 with retryAfterSeconds when the mail fails', async () => {
      seed();
      clock.advance(60_000);
      mailService.send.mockRejectedValue(new MailDeliveryError());

      const body = expectHttpError(await rejection(resend()), 503);

      expect(body).toStrictEqual({
        statusCode: 503,
        error: 'Service Unavailable',
        message: 'Confirmation email could not be sent',
        retryAfterSeconds: 60,
      });
      expect(row()).toMatchObject({
        secretHash: secretHasher.digestCode(attemptId, newCode),
        lastSentAt: clock.now(),
      });
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'challenge.mail_failed',
        ...logged,
        requestId: 'req-1',
      });
    });

    it('should never log the codes or the email', async () => {
      seed();
      clock.advance(60_000);

      await resend();

      expect(loggedLines()).not.toContain(oldCode);
      expect(loggedLines()).not.toContain(newCode);
      expect(loggedLines()).not.toContain(email);
    });
  });

  describe('link confirmation', () => {
    const baseUrl = 'https://app.example.test/login/confirm';
    const attemptId = '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f';
    const secret = `${'a1B2'.repeat(10)}x_-`;
    const newSecret = `${'Q9z8'.repeat(10)}-_y`;
    const invalidBody = {
      statusCode: 400,
      error: 'Bad Request',
      message: 'Invalid or expired sign-in code',
    };
    const logged = { userId, attemptId, method: LoginMethod.MagicLink };

    const seed = (overrides: Partial<LoginChallenge> = {}): void => {
      void challenges.save(
        Object.assign(new LoginChallenge(), {
          id: attemptId,
          userId,
          method: LoginMethod.MagicLink,
          secretHash: secretHasher.digestCode(attemptId, secret),
          lastSentAt: clock.now(),
          attempts: 0,
          consumedAt: null,
          consumedReason: null,
          ...overrides,
        }),
      );
    };

    const confirmToken = (token: string) => service.confirm({ token }, 'req-1');

    const row = (): LoginChallenge => challenges.rows.get(attemptId)!;

    beforeEach(() => {
      env.LOGIN_EMAIL_CONFIRMATION_ENABLED = 'true';
      env.LOGIN_EMAIL_CONFIRMATION_METHOD = 'magic_link';
      env.LOGIN_MAGIC_LINK_BASE_URL = baseUrl;
      users.findCredentialsByEmail.mockResolvedValue(
        credentials(UserStatus.Active),
      );
      passwordHasher.verify.mockResolvedValue(true);
      users.lockById.mockResolvedValue({
        id: userId,
        status: UserStatus.Active,
      });
      users.findById.mockResolvedValue({
        id: userId,
        email,
        status: UserStatus.Active,
      });
    });

    it('should store the digest of a 43-character secret and email the link with the token in the fragment', async () => {
      const result = await service.login({ email, password }, clientIp);

      const [attempt] = challenges.forUser(userId);
      expect(result).toMatchObject({
        kind: 'confirmation_required',
        method: LoginMethod.MagicLink,
        attemptId: attempt.id,
      });
      expect(attempt.method).toBe(LoginMethod.MagicLink);

      expect(mailService.send).toHaveBeenCalledTimes(1);
      const [mail] = mailService.send.mock.calls[0];
      expect(mail.to).toBe(email);
      const link = new RegExp(
        `${baseUrl.replaceAll('.', '\\.')}#token=${attempt.id}\\.([A-Za-z0-9_-]+)`,
      ).exec(mail.text);
      expect(link).not.toBeNull();
      const mailedSecret = link![1];
      expect(mailedSecret).toHaveLength(43);
      expect(attempt.secretHash).toBe(
        secretHasher.digestCode(attempt.id, mailedSecret),
      );
      expect(mail.text).not.toContain('?token');
      expect(mail.html).not.toContain('?token');
      expect(loggedLines()).not.toContain(mailedSecret);
    });

    it('should issue the pair and consume the attempt as confirmed for the right token', async () => {
      seed();
      clock.advance(30_000);

      await expect(confirmToken(`${attemptId}.${secret}`)).resolves.toEqual(
        pair,
      );

      expect(tokens.issuePair).toHaveBeenCalledWith(userId);
      expect(row()).toMatchObject({
        consumedReason: LoginChallengeConsumedReason.Confirmed,
        consumedAt: clock.now(),
      });
      expect(logSpy).toHaveBeenCalledWith({
        event: 'challenge.confirmed',
        ...logged,
        requestId: 'req-1',
      });
      expect(loggedLines()).not.toContain(secret);
    });

    it.each([
      ['no dot', `${attemptId}${secret}`],
      ['a second dot', `${attemptId}.${secret.slice(1)}.`],
      ['a non-UUID id', `not-a-uuid.${secret}`],
      ['an empty secret', `${attemptId}.`],
      ['a short secret', `${attemptId}.${secret.slice(1)}`],
      ['a secret outside base64url', `${attemptId}.${secret.slice(1)}+`],
    ])(
      'should answer 400 without a lookup for a token with %s',
      async (_case, token) => {
        seed();

        const body = expectHttpError(await rejection(confirmToken(token)), 400);

        expect(body).toStrictEqual(invalidBody);
        expect(challenges.findOne).not.toHaveBeenCalled();
        expect(users.lockById).not.toHaveBeenCalled();
      },
    );

    it('should answer 400 for a wrong secret without counting it', async () => {
      seed();

      const body = expectHttpError(
        await rejection(confirmToken(`${attemptId}.${newSecret}`)),
        400,
      );

      expect(body).toStrictEqual(invalidBody);
      expect(row()).toMatchObject({
        attempts: 0,
        consumedAt: null,
        consumedReason: null,
      });
      expect(challenges.update).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'challenge.wrong_code',
        ...logged,
        requestId: 'req-1',
      });
      expect(tokens.issuePair).not.toHaveBeenCalled();
    });

    it('should answer the same 400 for an unknown, used, replaced, or expired attempt', async () => {
      const token = `${attemptId}.${secret}`;
      const bodies: unknown[] = [];

      bodies.push(expectHttpError(await rejection(confirmToken(token)), 400));

      for (const reason of [
        LoginChallengeConsumedReason.Confirmed,
        LoginChallengeConsumedReason.Replaced,
      ]) {
        seed({ consumedAt: clock.now(), consumedReason: reason });
        bodies.push(expectHttpError(await rejection(confirmToken(token)), 400));
      }

      seed();
      clock.advance(10 * 60_000);
      bodies.push(expectHttpError(await rejection(confirmToken(token)), 400));
      expect(row()).toMatchObject({ attempts: 0, consumedAt: null });

      for (const body of bodies) {
        expect(body).toStrictEqual(invalidBody);
      }
      expect(tokens.issuePair).not.toHaveBeenCalled();
    });

    it('should answer 400 for a token naming a code attempt without counting it', async () => {
      seed({ method: LoginMethod.Otp });

      expectHttpError(
        await rejection(confirmToken(`${attemptId}.${secret}`)),
        400,
      );

      expect(row()).toMatchObject({ attempts: 0, consumedAt: null });
    });

    it('should answer 400 for a code sent to a link attempt without counting it', async () => {
      seed();

      expectHttpError(
        await rejection(service.confirm({ attemptId, code: '000042' })),
        400,
      );

      expect(row()).toMatchObject({ attempts: 0, consumedAt: null });
    });

    it('should consume the attempt as user_inactive and answer 401 for a non-active user', async () => {
      seed();
      users.lockById.mockResolvedValue({
        id: userId,
        status: UserStatus.Blocked,
      });

      const body = expectHttpError(
        await rejection(confirmToken(`${attemptId}.${secret}`)),
        401,
      );

      expect(body).toMatchObject({ code: 'invalid_credentials' });
      expect(row()).toMatchObject({
        consumedReason: LoginChallengeConsumedReason.UserInactive,
      });
    });

    it('should keep the link method on resend and email a new link', async () => {
      seed({ attempts: 0 });
      clock.advance(60_000);
      jest.spyOn(secretHasher, 'generateToken').mockReturnValue(newSecret);

      const result = await service.resend({ attemptId }, 'req-1');

      expect(result).toMatchObject({ method: LoginMethod.MagicLink });
      expect(row()).toMatchObject({
        method: LoginMethod.MagicLink,
        secretHash: secretHasher.digestCode(attemptId, newSecret),
        lastSentAt: clock.now(),
      });
      const [mail] = mailService.send.mock.calls[0];
      expect(mail.text).toContain(`${baseUrl}#token=${attemptId}.${newSecret}`);
      expect(loggedLines()).not.toContain(newSecret);
    });
  });
});
