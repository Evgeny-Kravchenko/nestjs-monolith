import { Test } from '@nestjs/testing';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { OriginCsrfGuard } from '@/core/http/origin-csrf.guard';

import { AuthThrottlerGuard } from '../http/auth-throttler.guard';
import { AuthCookies } from '../tokens/auth-cookies';
import { LoginController } from './login.controller';
import { LoginService } from './login.service';

describe('LoginController', () => {
  // The guards have their own specs and run in e2e; here they only need to let calls through
  const allowAll = { canActivate: () => true };
  const dto = { email: 'user@example.com', password: 'correct horse' };
  const pair = { accessToken: 'access.jwt', refreshToken: 'refresh.jwt' };
  const request = { ip: '203.0.113.7', id: 'req-1' } as FastifyRequest;
  let status: jest.Mock;
  let reply: FastifyReply;
  let loginService: { login: jest.Mock; confirm: jest.Mock; resend: jest.Mock };
  let authCookies: { set: jest.Mock };
  let controller: LoginController;

  beforeEach(async () => {
    status = jest.fn();
    reply = { status } as unknown as FastifyReply;
    loginService = {
      login: jest.fn().mockResolvedValue({ kind: 'signed_in', pair }),
      confirm: jest.fn().mockResolvedValue(pair),
      resend: jest.fn(),
    };
    authCookies = { set: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      controllers: [LoginController],
      providers: [
        { provide: LoginService, useValue: loginService },
        { provide: AuthCookies, useValue: authCookies },
      ],
    })
      .overrideGuard(OriginCsrfGuard)
      .useValue(allowAll)
      .overrideGuard(AuthThrottlerGuard)
      .useValue(allowAll)
      .compile();

    controller = moduleRef.get(LoginController);
  });

  it('should pass the body and the client IP to the service', async () => {
    await controller.login(dto, request, reply);

    expect(loginService.login).toHaveBeenCalledWith(
      dto,
      '203.0.113.7',
      'req-1',
    );
  });

  it('should set the cookies on the reply when signed in, and return no body', async () => {
    await expect(
      controller.login(dto, request, reply),
    ).resolves.toBeUndefined();

    expect(authCookies.set).toHaveBeenCalledWith(reply, pair);
    expect(status).not.toHaveBeenCalled();
  });

  it('should answer 202 with the confirmation fields and set no cookie when confirmation is required', async () => {
    const attemptId = '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f';
    loginService.login.mockResolvedValue({
      kind: 'confirmation_required',
      confirmationRequired: true,
      method: 'otp',
      attemptId,
      expiresInSeconds: 600,
      resendAfterSeconds: 60,
    });

    const body = await controller.login(dto, request, reply);

    expect(status).toHaveBeenCalledWith(202);
    expect({ ...body }).toStrictEqual({
      confirmationRequired: true,
      method: 'otp',
      attemptId,
      expiresInSeconds: 600,
      resendAfterSeconds: 60,
    });
    expect(authCookies.set).not.toHaveBeenCalled();
  });

  it('should set no cookie when the service rejects', async () => {
    loginService.login.mockRejectedValue(new Error('rejected'));

    await expect(controller.login(dto, request, reply)).rejects.toThrow(
      'rejected',
    );
    expect(authCookies.set).not.toHaveBeenCalled();
  });

  describe('confirm', () => {
    const confirmDto = {
      attemptId: '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f',
      code: '042817',
    };

    it('should pass the body to the service, set the cookies, and return no body', async () => {
      await expect(
        controller.confirm(confirmDto, request, reply),
      ).resolves.toBeUndefined();

      expect(loginService.confirm).toHaveBeenCalledWith(confirmDto, 'req-1');
      expect(authCookies.set).toHaveBeenCalledWith(reply, pair);
    });

    it('should set no cookie when the service rejects', async () => {
      loginService.confirm.mockRejectedValue(new Error('rejected'));

      await expect(
        controller.confirm(confirmDto, request, reply),
      ).rejects.toThrow('rejected');
      expect(authCookies.set).not.toHaveBeenCalled();
    });
  });

  describe('resend', () => {
    it('should pass the body and request id to the service and return the resend fields', async () => {
      const attemptId = '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f';
      const accepted = {
        method: 'otp',
        attemptId,
        expiresInSeconds: 600,
        resendAfterSeconds: 60,
      };
      loginService.resend.mockResolvedValue(accepted);

      const body = await controller.resend({ attemptId }, request);

      expect(loginService.resend).toHaveBeenCalledWith({ attemptId }, 'req-1');
      expect({ ...body }).toStrictEqual(accepted);
    });
  });
});
