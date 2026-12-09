import {
  ExecutionContext,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import { UserStatus } from '@/modules/users/user-status.enum';
import { UsersService } from '@/modules/users/users.service';

import { AccessTokenGuard } from './access-token.guard';
import { TokenService } from './token.service';
import { TokenFailureCategory } from './tokens.types';

describe('AccessTokenGuard', () => {
  const userId = '7d3f6c2a-1b4e-4f5a-9c8d-0e1f2a3b4c5d';
  const accessToken = 'access.jwt';

  let tokens: { verify: jest.Mock };
  let users: { findStatusById: jest.Mock };
  let guard: AccessTokenGuard;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  // Any header read throws: the guard may look only at the access_token cookie
  const requestWith = (cookies: Record<string, string> | undefined) =>
    ({
      cookies,
      headers: new Proxy(
        {},
        {
          get: (_target, name) => {
            throw new Error(`header read: ${String(name)}`);
          },
        },
      ),
    }) as unknown as FastifyRequest & { userId?: string };

  const contextFor = (request: FastifyRequest) =>
    ({
      switchToHttp: () => ({ getRequest: () => request }),
    }) as unknown as ExecutionContext;

  const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('Expected the guard to reject');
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
    tokens = { verify: jest.fn().mockResolvedValue({ ok: true, userId }) };
    users = {
      findStatusById: jest
        .fn()
        .mockResolvedValue({ id: userId, status: UserStatus.Active }),
    };
    guard = new AccessTokenGuard(
      tokens as unknown as TokenService,
      users as unknown as UsersService,
    );
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should let an active user through and remember the user id', async () => {
    const request = requestWith({ access_token: accessToken });

    await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
    expect(tokens.verify).toHaveBeenCalledWith(accessToken, 'access');
    expect(users.findStatusById).toHaveBeenCalledWith(userId);
    expect(request.userId).toBe(userId);
  });

  it.each([
    ['no cookies at all', undefined],
    ['other cookies only', { refresh_token: 'refresh.jwt' }],
  ])(
    'should pass an absent access cookie on as missing (%s)',
    async (_name, cookies) => {
      tokens.verify.mockResolvedValue({ ok: false, category: 'missing' });

      expectInvalidSession(
        await rejection(guard.canActivate(contextFor(requestWith(cookies)))),
      );
      expect(tokens.verify).toHaveBeenCalledWith(undefined, 'access');
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'access.rejected',
        category: 'missing',
      });
    },
  );

  it.each<TokenFailureCategory>([
    'missing',
    'malformed',
    'signature',
    'expired',
    'claims',
    'token_use',
  ])('should answer the same 401 and log the %s category', async (category) => {
    tokens.verify.mockResolvedValue({ ok: false, category });

    expectInvalidSession(
      await rejection(
        guard.canActivate(
          contextFor(requestWith({ access_token: accessToken })),
        ),
      ),
    );
    expect(warnSpy).toHaveBeenCalledWith({
      event: 'access.rejected',
      category,
    });
    expect(users.findStatusById).not.toHaveBeenCalled();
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
      const request = requestWith({ access_token: accessToken });

      expectInvalidSession(
        await rejection(guard.canActivate(contextFor(request))),
      );
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'access.rejected',
        category: 'user_inactive',
      });
      expect(request.userId).toBeUndefined();
    },
  );

  it('should answer 503 and log the database dependency when the status lookup fails', async () => {
    users.findStatusById.mockRejectedValue(new Error('connection refused'));

    await expect(
      guard.canActivate(contextFor(requestWith({ access_token: accessToken }))),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(errorSpy).toHaveBeenCalledWith({
      event: 'dependency.unavailable',
      dependency: 'database',
    });
  });
});
