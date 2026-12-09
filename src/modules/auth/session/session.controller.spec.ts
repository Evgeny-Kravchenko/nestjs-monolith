import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { OriginCsrfGuard } from '@/core/http/origin-csrf.guard';

import { AuthThrottlerGuard } from '../http/auth-throttler.guard';
import { AuthCookies } from '../tokens/auth-cookies';
import { SessionController } from './session.controller';
import { SessionService } from './session.service';

describe('SessionController', () => {
  // The guards have their own specs and run in e2e; here they only need to let calls through
  const allowAll = { canActivate: () => true };
  const pair = {
    accessToken: 'new.access.jwt',
    refreshToken: 'new.refresh.jwt',
  };
  const reply = {} as FastifyReply;

  let sessionService: { refresh: jest.Mock };
  let authCookies: { set: jest.Mock; clear: jest.Mock };
  let controller: SessionController;

  // Any header read throws: refresh may look only at the refresh_token cookie
  const requestWith = (cookies: Record<string, string> | undefined) =>
    ({
      cookies,
      id: 'req-1',
      body: { refresh_token: 'from.body' },
      query: { refresh_token: 'from.query' },
      headers: new Proxy(
        {},
        {
          get: (_target, name) => {
            throw new Error(`header read: ${String(name)}`);
          },
        },
      ),
    }) as unknown as FastifyRequest;

  beforeEach(async () => {
    sessionService = { refresh: jest.fn().mockResolvedValue(pair) };
    authCookies = { set: jest.fn(), clear: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      controllers: [SessionController],
      providers: [
        { provide: SessionService, useValue: sessionService },
        { provide: AuthCookies, useValue: authCookies },
      ],
    })
      .overrideGuard(OriginCsrfGuard)
      .useValue(allowAll)
      .overrideGuard(AuthThrottlerGuard)
      .useValue(allowAll)
      .compile();

    controller = moduleRef.get(SessionController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should pass only the refresh cookie to the service', async () => {
    await controller.refresh(
      requestWith({ refresh_token: 'refresh.jwt', access_token: 'access.jwt' }),
      reply,
    );

    expect(sessionService.refresh).toHaveBeenCalledWith('refresh.jwt', 'req-1');
  });

  it('should pass undefined when there is no refresh cookie, ignoring body and query', async () => {
    await controller.refresh(requestWith(undefined), reply);

    expect(sessionService.refresh).toHaveBeenCalledWith(undefined, 'req-1');
  });

  it('should set the new cookies on the reply and return no body', async () => {
    await expect(
      controller.refresh(requestWith({ refresh_token: 'refresh.jwt' }), reply),
    ).resolves.toBeUndefined();

    expect(authCookies.set).toHaveBeenCalledWith(reply, pair);
  });

  it('should set no cookie when the service rejects', async () => {
    sessionService.refresh.mockRejectedValue(new Error('rejected'));

    await expect(
      controller.refresh(requestWith({ refresh_token: 'refresh.jwt' }), reply),
    ).rejects.toThrow('rejected');
    expect(authCookies.set).not.toHaveBeenCalled();
  });

  describe('logout', () => {
    const logoutRequest = { id: 'req-1' } as FastifyRequest;

    it('should clear both cookies exactly once and return no body', () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation();

      expect(controller.logout(logoutRequest, reply)).toBeUndefined();

      expect(authCookies.clear).toHaveBeenCalledTimes(1);
      expect(authCookies.clear).toHaveBeenCalledWith(reply);
      expect(authCookies.set).not.toHaveBeenCalled();
    });

    it('should not verify any token or look up any user', () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation();

      controller.logout(logoutRequest, reply);

      expect(sessionService.refresh).not.toHaveBeenCalled();
    });

    it('should log the logout event without any user data', () => {
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();

      controller.logout(logoutRequest, reply);

      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith({
        event: 'logout',
        requestId: 'req-1',
      });
    });
  });
});
