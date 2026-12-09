import type { FastifyReply } from 'fastify';

import { ConfigService } from '@/core/config/config.service';

import { AuthCookies } from './auth-cookies';

describe('AuthCookies', () => {
  const pair = { accessToken: 'access.jwt', refreshToken: 'refresh.jwt' };

  let reply: { setCookie: jest.Mock; clearCookie: jest.Mock };

  const cookiesWith = (sameSite?: string) =>
    new AuthCookies({
      get: (key: string) =>
        key === 'AUTH_COOKIE_SAMESITE' ? (sameSite ?? 'strict') : undefined,
    } as unknown as ConfigService);

  const optionsFor = (mock: jest.Mock, name: string) =>
    (mock.mock.calls as [string, ...unknown[]][])
      .find(([cookie]) => cookie === name)
      ?.at(-1) as Record<string, unknown> | undefined;

  beforeEach(() => {
    reply = { setCookie: jest.fn(), clearCookie: jest.fn() };
  });

  describe('set', () => {
    it('should set the access cookie for every path with a 15-minute lifetime', () => {
      cookiesWith().set(reply as unknown as FastifyReply, pair);

      expect(reply.setCookie).toHaveBeenCalledWith(
        'access_token',
        'access.jwt',
        {
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/',
          maxAge: 900,
        },
      );
    });

    it('should set the refresh cookie only for /auth/refresh with a 30-day lifetime', () => {
      cookiesWith().set(reply as unknown as FastifyReply, pair);

      expect(reply.setCookie).toHaveBeenCalledWith(
        'refresh_token',
        'refresh.jwt',
        {
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/auth/refresh',
          maxAge: 2_592_000,
        },
      );
    });

    it('should never scope the cookies to a domain', () => {
      cookiesWith().set(reply as unknown as FastifyReply, pair);

      expect(reply.setCookie).toHaveBeenCalledTimes(2);
      for (const name of ['access_token', 'refresh_token']) {
        expect(optionsFor(reply.setCookie, name)).not.toHaveProperty('domain');
      }
    });
  });

  describe('clear', () => {
    it('should clear both cookies with the attributes they were set with', () => {
      cookiesWith().clear(reply as unknown as FastifyReply);

      expect(reply.clearCookie).toHaveBeenCalledTimes(2);
      expect(reply.clearCookie).toHaveBeenCalledWith('access_token', {
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/',
      });
      expect(reply.clearCookie).toHaveBeenCalledWith('refresh_token', {
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/auth/refresh',
      });
    });
  });

  describe('cross-site mode', () => {
    it('should use SameSite=None with Secure for set and clear', () => {
      const cookies = cookiesWith('none');

      cookies.set(reply as unknown as FastifyReply, pair);
      cookies.clear(reply as unknown as FastifyReply);

      for (const mock of [reply.setCookie, reply.clearCookie]) {
        for (const name of ['access_token', 'refresh_token']) {
          expect(optionsFor(mock, name)).toMatchObject({
            sameSite: 'none',
            secure: true,
          });
        }
      }
    });
  });
});
