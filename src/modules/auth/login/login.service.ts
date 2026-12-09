import { randomBytes, randomUUID } from 'node:crypto';

import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { QueryFailedError, Repository } from 'typeorm';
import { Transactional } from 'typeorm-transactional';

import { CLOCK, type Clock } from '@/core/clock/clock';
import { ConfigService } from '@/core/config/config.service';
import { codedHttpException } from '@/core/http/coded-http.exception';
import { callDependency } from '@/core/http/dependency-unavailable';
import { TooManyRequestsException } from '@/core/http/too-many-requests.exception';
import { MailService } from '@/core/mail/mail.service';
import { MailDeliveryError, OutgoingMail } from '@/core/mail/mail.types';
import { UserStatus } from '@/modules/users/user-status.enum';
import { UsersService } from '@/modules/users/users.service';

import { EmailPseudonymizer } from '../crypto/email-pseudonymizer';
import { PasswordHasher } from '../crypto/password-hasher';
import { LOGIN_SECRET_HASHER, SecretHasher } from '../crypto/secret-hasher';
import { TokenService } from '../tokens/token.service';
import { TokenPair } from '../tokens/tokens.types';
import { ConfirmLoginDto } from './dto/confirm-login.dto';
import { LoginDto } from './dto/login.dto';
import { ResendLoginDto } from './dto/resend-login.dto';
import { LoginChallenge } from './entities/login-challenge.entity';
import { LoginChallengeConsumedReason } from './login-challenge-consumed-reason.enum';
import { LoginFailureLimiter } from './login-failure-limiter';
import { buildLoginMagicLinkMail, buildLoginOtpMail } from './login-mail';
import { LoginMethod } from './login-method.enum';
import { LoginResult, ResendAccepted } from './login.types';

const ATTEMPT_TTL_SECONDS = 600;
const RESEND_AFTER_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const CODE_FORMAT = /^\d{6}$/;
const LINK_SECRET_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const UNIQUE_VIOLATION = '23505';
const UNCONSUMED_UNIQUE_INDEX = 'UQ_login_challenges_user_id_unconsumed';

type SubmittedSecret = {
  method: LoginMethod;
  attemptId: string;
  secret: string;
};

type OpenOutcome =
  | { kind: 'opened'; challenge: LoginChallenge; secret: string }
  | { kind: 'paused'; retryAfterSeconds: number }
  | { kind: 'user_inactive' };

type ConfirmOutcome =
  | { kind: 'confirmed'; challenge: LoginChallenge; pair: TokenPair }
  | {
      kind: 'rejected';
      reason: 'unknown' | 'consumed' | 'exhausted';
    }
  | {
      kind: 'rejected';
      reason: 'wrong_code' | 'exhausted_now' | 'expired' | 'user_inactive';
      challenge: LoginChallenge;
    };

type ResendOutcome =
  | {
      kind: 'reissued';
      challenge: LoginChallenge;
      secret: string;
      email: string;
    }
  | { kind: 'paused'; retryAfterSeconds: number }
  | { kind: 'rejected'; reason: 'unknown' | 'consumed' | 'exhausted' }
  | { kind: 'user_inactive'; challenge: LoginChallenge };

type ConfirmationRequired = Extract<
  LoginResult,
  { kind: 'confirmation_required' }
>;

@Injectable()
export class LoginService implements OnModuleInit {
  private readonly logger = new Logger('Login');
  private dummyHash = '';

  constructor(
    private readonly usersService: UsersService,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokenService: TokenService,
    private readonly pseudonymizer: EmailPseudonymizer,
    private readonly config: ConfigService,
    @Inject(LOGIN_SECRET_HASHER) private readonly secretHasher: SecretHasher,
    private readonly mailService: MailService,
    @Inject(CLOCK) private readonly clock: Clock,
    @InjectRepository(LoginChallenge)
    private readonly challenges: Repository<LoginChallenge>,
    private readonly failureLimiter: LoginFailureLimiter,
  ) {}

  // Unknown emails are verified against this hash so they cost as much time as known ones
  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.passwordHasher.hash(
      randomBytes(32).toString('base64url'),
    );
  }

  async login(
    dto: LoginDto,
    clientIp: string,
    requestId?: string,
  ): Promise<LoginResult> {
    const subject = this.pseudonymizer.pseudonym(dto.email);
    const limiterKey = `${subject}:${clientIp}`;
    const limit = this.failureLimiter.check(limiterKey);
    if (limit.blocked) {
      this.logger.warn({
        event: 'rate_limit.hit',
        limiter: 'email_ip',
        subject,
        requestId,
      });
      throw new TooManyRequestsException(
        'Too many failed sign-in attempts',
        limit.retryAfterSeconds,
      );
    }

    const credentials = await callDependency(this.logger, 'database', () =>
      this.usersService.findCredentialsByEmail(dto.email),
    );
    const passwordMatches = await this.passwordHasher.verify(
      credentials?.passwordHash ?? this.dummyHash,
      dto.password,
    );

    if (
      !credentials ||
      !passwordMatches ||
      credentials.status !== UserStatus.Active
    ) {
      this.failureLimiter.record(limiterKey);
      this.logger.warn({
        event: 'login.failed',
        reason: 'credentials',
        subject,
        requestId,
      });
      throw invalidCredentials();
    }

    if (
      String(this.config.get('LOGIN_EMAIL_CONFIRMATION_ENABLED')) === 'true'
    ) {
      return this.requireConfirmation(
        credentials.id,
        dto.email,
        limiterKey,
        requestId,
      );
    }

    const pair = await callDependency(this.logger, 'signing', () =>
      this.tokenService.issuePair(credentials.id),
    );
    this.logger.log({
      event: 'login.success',
      userId: credentials.id,
      requestId,
    });
    return { kind: 'signed_in', pair };
  }

  async confirm(dto: ConfirmLoginDto, requestId?: string): Promise<TokenPair> {
    const submitted = submittedSecret(dto);
    if (!submitted) {
      throw invalidConfirmation();
    }

    const outcome = await callDependency(
      this.logger,
      'database',
      async (): Promise<ConfirmOutcome> => {
        const userId = await this.ownerOf(submitted.attemptId);
        return userId
          ? this.confirmSecret(submitted, userId)
          : { kind: 'rejected', reason: 'unknown' };
      },
    );

    if (outcome.kind === 'confirmed') {
      this.logger.log({
        event: 'challenge.confirmed',
        ...challengeContext(outcome.challenge),
        requestId,
      });
      return outcome.pair;
    }

    switch (outcome.reason) {
      case 'unknown':
      case 'consumed':
        throw invalidConfirmation();
      case 'exhausted':
        throw attemptExhausted();
      case 'user_inactive':
        this.logger.warn({
          event: 'challenge.user_inactive',
          ...challengeContext(outcome.challenge),
          requestId,
        });
        throw invalidCredentials();
      case 'wrong_code':
      case 'exhausted_now':
      case 'expired':
        this.logger.warn({
          event: CONFIRM_REJECTION_EVENTS[outcome.reason],
          ...challengeContext(outcome.challenge),
          requestId,
        });
        throw invalidConfirmation();
    }
  }

  async resend(
    dto: ResendLoginDto,
    requestId?: string,
  ): Promise<ResendAccepted> {
    const outcome = await callDependency(
      this.logger,
      'database',
      async (): Promise<ResendOutcome> => {
        const userId = await this.ownerOf(dto.attemptId);
        return userId
          ? this.reissueSecret(dto.attemptId, userId)
          : { kind: 'rejected', reason: 'unknown' };
      },
    );

    switch (outcome.kind) {
      case 'rejected':
        if (outcome.reason === 'exhausted') {
          throw attemptExhausted();
        }
        throw noOpenAttempt();
      case 'user_inactive':
        this.logger.warn({
          event: 'challenge.user_inactive',
          ...challengeContext(outcome.challenge),
          requestId,
        });
        throw noOpenAttempt();
      case 'paused':
        throw new TooManyRequestsException(
          'Please wait before requesting another email',
          outcome.retryAfterSeconds,
        );
    }

    const { challenge, secret, email } = outcome;
    this.logger.log({
      event: 'challenge.resent',
      ...challengeContext(challenge),
      requestId,
    });
    await this.sendSecret(email, challenge, secret, requestId, {});

    return {
      method: challenge.method,
      attemptId: challenge.id,
      expiresInSeconds: ATTEMPT_TTL_SECONDS,
      resendAfterSeconds: RESEND_AFTER_SECONDS,
    };
  }

  private async requireConfirmation(
    userId: string,
    email: string,
    limiterKey: string,
    requestId: string | undefined,
  ): Promise<ConfirmationRequired> {
    const outcome = await callDependency(this.logger, 'database', () =>
      this.openChallengeRetrying(userId, this.confirmationMethod()),
    );
    if (outcome.kind === 'user_inactive') {
      this.failureLimiter.record(limiterKey);
      throw invalidCredentials();
    }
    if (outcome.kind === 'paused') {
      throw new TooManyRequestsException(
        'Please wait before requesting another email',
        outcome.retryAfterSeconds,
      );
    }

    const { challenge, secret } = outcome;
    this.logger.log({
      event: 'challenge.created',
      ...challengeContext(challenge),
      requestId,
    });
    await this.sendSecret(email, challenge, secret, requestId, {
      confirmationRequired: true,
      method: challenge.method,
      attemptId: challenge.id,
    });

    return {
      kind: 'confirmation_required',
      confirmationRequired: true,
      method: challenge.method,
      attemptId: challenge.id,
      expiresInSeconds: ATTEMPT_TTL_SECONDS,
      resendAfterSeconds: RESEND_AFTER_SECONDS,
    };
  }

  // The attempt and its send time stay on failure: the next email waits out the pause like any other
  private async sendSecret(
    email: string,
    challenge: LoginChallenge,
    secret: string,
    requestId: string | undefined,
    failureFields: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.mailService.send(this.buildMail(email, challenge, secret));
    } catch (error) {
      if (error instanceof MailDeliveryError) {
        this.logger.warn({
          event: 'challenge.mail_failed',
          ...challengeContext(challenge),
          requestId,
        });
        throw new ServiceUnavailableException({
          statusCode: HttpStatus.SERVICE_UNAVAILABLE,
          error: 'Service Unavailable',
          message: 'Confirmation email could not be sent',
          ...failureFields,
          retryAfterSeconds: RESEND_AFTER_SECONDS,
        });
      }
      throw error;
    }
  }

  private buildMail(
    email: string,
    challenge: LoginChallenge,
    secret: string,
  ): OutgoingMail {
    if (challenge.method === LoginMethod.Otp) {
      return buildLoginOtpMail(email, secret);
    }
    // The fragment never reaches a server, so the token stays out of every access log
    const link = new URL(this.config.get('LOGIN_MAGIC_LINK_BASE_URL'));
    link.hash = `token=${challenge.id}.${secret}`;
    return buildLoginMagicLinkMail(email, link.toString());
  }

  private generateSecret(method: LoginMethod): string {
    return method === LoginMethod.Otp
      ? this.secretHasher.generateCode()
      : this.secretHasher.generateToken();
  }

  // Read without a lock: the transaction that follows locks the user first, then the attempt
  private async ownerOf(attemptId: string): Promise<string | null> {
    const owner = await this.challenges.findOne({
      select: { id: true, userId: true },
      where: { id: attemptId },
    });
    return owner?.userId ?? null;
  }

  // A sign-in that lost the race for the one live attempt runs again and then sees the pause
  private async openChallengeRetrying(
    userId: string,
    method: LoginMethod,
  ): Promise<OpenOutcome> {
    try {
      return await this.openChallenge(userId, method);
    } catch (error) {
      if (isUnconsumedUniqueViolation(error)) {
        return this.openChallenge(userId, method);
      }
      throw error;
    }
  }

  // Commits before the email is sent: a failed delivery keeps the attempt
  @Transactional()
  private async openChallenge(
    userId: string,
    method: LoginMethod,
  ): Promise<OpenOutcome> {
    const user = await this.usersService.lockById(userId);
    if (user?.status !== UserStatus.Active) {
      return { kind: 'user_inactive' };
    }

    const now = this.clock.now();
    const latest = await this.challenges.findOne({
      where: { userId },
      order: { createdAt: 'DESC' },
      lock: { mode: 'pessimistic_write' },
    });

    if (latest) {
      const waitMs =
        latest.lastSentAt.getTime() +
        RESEND_AFTER_SECONDS * 1000 -
        now.getTime();
      const pausing =
        latest.consumedAt === null ||
        latest.consumedReason ===
          LoginChallengeConsumedReason.AttemptsExhausted;
      if (pausing && waitMs > 0) {
        return { kind: 'paused', retryAfterSeconds: Math.ceil(waitMs / 1000) };
      }
      if (latest.consumedAt === null) {
        await this.challenges.update(
          { id: latest.id },
          {
            consumedAt: now,
            consumedReason: LoginChallengeConsumedReason.Replaced,
          },
        );
      }
    }

    const id = randomUUID();
    const secret = this.generateSecret(method);
    const challenge = await this.challenges.save(
      this.challenges.create({
        id,
        userId,
        method,
        secretHash: this.secretHasher.digestCode(id, secret),
        lastSentAt: now,
        attempts: 0,
        consumedAt: null,
        consumedReason: null,
      }),
    );
    return { kind: 'opened', challenge, secret };
  }

  // Returns instead of throwing: an exception would roll back the counted wrong entry
  @Transactional()
  private async confirmSecret(
    submitted: SubmittedSecret,
    userId: string,
  ): Promise<ConfirmOutcome> {
    const user = await this.usersService.lockById(userId);
    const challenge = await this.challenges.findOne({
      where: { id: submitted.attemptId },
      lock: { mode: 'pessimistic_write' },
    });

    // A secret of the other method can never match, so nothing is counted or consumed
    if (!challenge || challenge.method !== submitted.method) {
      return { kind: 'rejected', reason: 'unknown' };
    }
    if (challenge.consumedAt) {
      return {
        kind: 'rejected',
        reason:
          challenge.consumedReason ===
          LoginChallengeConsumedReason.AttemptsExhausted
            ? 'exhausted'
            : 'consumed',
      };
    }

    const now = this.clock.now();
    if (user?.status !== UserStatus.Active) {
      await this.consume(challenge, LoginChallengeConsumedReason.UserInactive);
      return { kind: 'rejected', reason: 'user_inactive', challenge };
    }
    if (
      now.getTime() >=
      challenge.lastSentAt.getTime() + ATTEMPT_TTL_SECONDS * 1000
    ) {
      return { kind: 'rejected', reason: 'expired', challenge };
    }

    const wellFormed =
      challenge.method !== LoginMethod.Otp ||
      CODE_FORMAT.test(submitted.secret);
    const matches =
      wellFormed &&
      this.secretHasher.matches(
        challenge.secretHash,
        this.secretHasher.digestCode(challenge.id, submitted.secret),
      );

    // A 256-bit link secret cannot be guessed, so a wrong one is not counted
    if (!matches && challenge.method === LoginMethod.MagicLink) {
      return { kind: 'rejected', reason: 'wrong_code', challenge };
    }
    if (!matches) {
      const attempts = challenge.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await this.challenges.update(
          { id: challenge.id },
          {
            attempts,
            consumedAt: now,
            consumedReason: LoginChallengeConsumedReason.AttemptsExhausted,
          },
        );
        return { kind: 'rejected', reason: 'exhausted_now', challenge };
      }
      await this.challenges.update({ id: challenge.id }, { attempts });
      return { kind: 'rejected', reason: 'wrong_code', challenge };
    }

    // Signed before the consume is written: a signing failure rolls back and the code stays usable
    const pair = await callDependency(this.logger, 'signing', () =>
      this.tokenService.issuePair(userId),
    );
    await this.consume(challenge, LoginChallengeConsumedReason.Confirmed);
    return { kind: 'confirmed', challenge, pair };
  }

  // Commits before the email is sent, like sign-in: a failed delivery keeps the new code
  @Transactional()
  private async reissueSecret(
    attemptId: string,
    userId: string,
  ): Promise<ResendOutcome> {
    const user = await this.usersService.lockById(userId);
    const challenge = await this.challenges.findOne({
      where: { id: attemptId },
      lock: { mode: 'pessimistic_write' },
    });

    if (!challenge) {
      return { kind: 'rejected', reason: 'unknown' };
    }
    if (challenge.consumedAt) {
      return {
        kind: 'rejected',
        reason:
          challenge.consumedReason ===
          LoginChallengeConsumedReason.AttemptsExhausted
            ? 'exhausted'
            : 'consumed',
      };
    }
    if (user?.status !== UserStatus.Active) {
      await this.consume(challenge, LoginChallengeConsumedReason.UserInactive);
      return { kind: 'user_inactive', challenge };
    }

    const now = this.clock.now();
    const waitMs =
      challenge.lastSentAt.getTime() +
      RESEND_AFTER_SECONDS * 1000 -
      now.getTime();
    if (waitMs > 0) {
      return { kind: 'paused', retryAfterSeconds: Math.ceil(waitMs / 1000) };
    }

    const account = await this.usersService.findById(userId);
    if (!account) {
      return { kind: 'rejected', reason: 'unknown' };
    }
    const secret = this.generateSecret(challenge.method);
    await this.challenges.update(
      { id: challenge.id },
      {
        secretHash: this.secretHasher.digestCode(challenge.id, secret),
        lastSentAt: now,
        attempts: 0,
      },
    );
    return { kind: 'reissued', challenge, secret, email: account.email };
  }

  private async consume(
    challenge: LoginChallenge,
    reason: LoginChallengeConsumedReason,
  ): Promise<void> {
    await this.challenges.update(
      { id: challenge.id },
      { consumedAt: this.clock.now(), consumedReason: reason },
    );
  }

  private confirmationMethod(): LoginMethod {
    return this.config.get('LOGIN_EMAIL_CONFIRMATION_METHOD') === 'magic_link'
      ? LoginMethod.MagicLink
      : LoginMethod.Otp;
  }
}

const CONFIRM_REJECTION_EVENTS = {
  wrong_code: 'challenge.wrong_code',
  exhausted_now: 'challenge.exhausted',
  expired: 'challenge.expired',
} as const;

// Checked before any lookup: a malformed token cannot name a row worth locking
function submittedSecret(dto: ConfirmLoginDto): SubmittedSecret | null {
  if (dto.token === undefined) {
    return dto.attemptId
      ? {
          method: LoginMethod.Otp,
          attemptId: dto.attemptId,
          secret: dto.code ?? '',
        }
      : null;
  }
  const dot = dto.token.indexOf('.');
  const attemptId = dto.token.slice(0, dot);
  const secret = dto.token.slice(dot + 1);
  return dot > 0 && isUUID(attemptId) && LINK_SECRET_FORMAT.test(secret)
    ? { method: LoginMethod.MagicLink, attemptId, secret }
    : null;
}

function challengeContext(challenge: LoginChallenge): {
  userId: string;
  attemptId: string;
  method: LoginMethod;
} {
  return {
    userId: challenge.userId,
    attemptId: challenge.id,
    method: challenge.method,
  };
}

function invalidCredentials(): HttpException {
  return codedHttpException(
    HttpStatus.UNAUTHORIZED,
    'invalid_credentials',
    'Invalid email or password',
  );
}

function attemptExhausted(): HttpException {
  return new TooManyRequestsException('Too many wrong codes; sign in again');
}

function noOpenAttempt(): HttpException {
  return new BadRequestException('No open sign-in attempt to resend');
}

// One message for every 400, so a guesser cannot tell an unknown attempt from a wrong code
function invalidConfirmation(): HttpException {
  return new BadRequestException('Invalid or expired sign-in code');
}

function isUnconsumedUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError = error.driverError as {
    code?: string;
    constraint?: string;
  };
  return (
    driverError.code === UNIQUE_VIOLATION &&
    driverError.constraint === UNCONSUMED_UNIQUE_INDEX
  );
}
