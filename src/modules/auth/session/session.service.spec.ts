import {
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { UserStatus } from '@/modules/users/user-status.enum';
import { UsersService } from '@/modules/users/users.service';

import { TokenService } from '../tokens/token.service';
import { TokenFailureCategory } from '../tokens/tokens.types';
import { SessionService } from './session.service';

describe('SessionService', () => {
  const userId = '7d3f6c2a-1b4e-4f5a-9c8d-0e1f2a3b4c5d';
  const refreshToken = 'refresh.jwt';
  const pair = {
    accessToken: 'new.access.jwt',
    refreshToken: 'new.refresh.jwt',
  };

  let tokens: { verify: jest.Mock; issuePair: jest.Mock };
  let users: Record<
    'findStatusById' | 'findById' | 'findCredentialsByEmail' | 'lockById',
    jest.Mock
  >;
  let service: SessionService;
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('Expected the refresh to reject');
  };

  const expectInvalidSession = (error: unknown) => {
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(401);
    expect((error as HttpException).getResponse()).toStrictEqual({
      statusCode: 401,
      error: 'Unauthorized',
      code: 'invalid_session',
      message: 'Session is invalid or has expired',
    });
  };

  beforeEach(() => {
    tokens = {
      verify: jest.fn().mockResolvedValue({ ok: true, userId }),
      issuePair: jest.fn().mockResolvedValue(pair),
    };
    users = {
      findStatusById: jest
        .fn()
        .mockResolvedValue({ id: userId, status: UserStatus.Active }),
      findById: jest.fn(),
      findCredentialsByEmail: jest.fn(),
      lockById: jest.fn(),
    };
    service = new SessionService(
      tokens as unknown as TokenService,
      users as unknown as UsersService,
    );
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should issue a new pair for a valid refresh token of an active user', async () => {
    await expect(service.refresh(refreshToken)).resolves.toBe(pair);

    expect(tokens.verify).toHaveBeenCalledWith(refreshToken, 'refresh');
    expect(users.findStatusById).toHaveBeenCalledWith(userId);
    expect(tokens.issuePair).toHaveBeenCalledWith(userId);
    expect(logSpy).toHaveBeenCalledWith({ event: 'refresh.success', userId });
  });

  it('should only read the user and never write anything', async () => {
    await service.refresh(refreshToken);

    expect(users.lockById).not.toHaveBeenCalled();
    expect(users.findById).not.toHaveBeenCalled();
    expect(users.findCredentialsByEmail).not.toHaveBeenCalled();
  });

  it.each<TokenFailureCategory>([
    'missing',
    'malformed',
    'signature',
    'expired',
    'claims',
    'token_use',
  ])('should answer the same 401 and log the %s category', async (category) => {
    tokens.verify.mockResolvedValue({ ok: false, category });

    expectInvalidSession(await rejection(service.refresh(refreshToken)));
    expect(warnSpy).toHaveBeenCalledWith({
      event: 'refresh.failed',
      category,
    });
    expect(users.findStatusById).not.toHaveBeenCalled();
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it('should pass an absent cookie on to verification', async () => {
    tokens.verify.mockResolvedValue({ ok: false, category: 'missing' });

    expectInvalidSession(await rejection(service.refresh(undefined)));
    expect(tokens.verify).toHaveBeenCalledWith(undefined, 'refresh');
  });

  it.each([
    ['missing', null],
    ...[
      UserStatus.Pending,
      UserStatus.Blocked,
      UserStatus.Deleting,
      UserStatus.Deleted,
    ].map((status) => [status, { id: userId, status }] as const),
  ])(
    'should answer the same 401 for a %s user as user_inactive',
    async (_name, user) => {
      users.findStatusById.mockResolvedValue(user);

      expectInvalidSession(await rejection(service.refresh(refreshToken)));
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'refresh.failed',
        category: 'user_inactive',
      });
      expect(tokens.issuePair).not.toHaveBeenCalled();
    },
  );

  it('should answer 503 and log the database dependency when the status lookup fails', async () => {
    users.findStatusById.mockRejectedValue(new Error('connection refused'));

    await expect(service.refresh(refreshToken)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(errorSpy).toHaveBeenCalledWith({
      event: 'dependency.unavailable',
      dependency: 'database',
    });
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it('should answer 503 and log the signing dependency when issuing fails', async () => {
    tokens.issuePair.mockRejectedValue(new Error('sign failed'));

    await expect(service.refresh(refreshToken)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(errorSpy).toHaveBeenCalledWith({
      event: 'dependency.unavailable',
      dependency: 'signing',
    });
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'refresh.success' }),
    );
  });
});
