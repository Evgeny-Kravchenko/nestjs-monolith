import type { LightMyRequestResponse } from 'fastify';

import { ConfigService } from '@/core/config/config.service';
import { UserStatus } from '@/modules/users/user-status.enum';

import {
  cookieHeader,
  createTestApp,
  createUser,
  expectNoSecretsLogged,
  parseSetCookies,
  setUserStatus,
  TestApp,
  uniqueEmail,
} from './support/create-test-app';
import { forgeJwt } from './support/jwt-forge';

const PASSWORD = 'correct horse 42';

const INVALID_SESSION = {
  statusCode: 401,
  error: 'Unauthorized',
  code: 'invalid_session',
  message: 'Session is invalid or has expired',
};

describe('Session (e2e)', () => {
  let testApp: TestApp;
  const usedEmails: string[] = [];
  const seenTokens: string[] = [];

  const decodePayload = (token: string): Record<string, unknown> =>
    JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    ) as Record<string, unknown>;

  const signedInUser = async (prefix: string) => {
    const email = uniqueEmail(prefix);
    usedEmails.push(email);
    const user = await createUser(testApp.app, {
      email,
      password: PASSWORD,
      status: UserStatus.Active,
    });
    const response = await testApp.app.inject({
      method: 'POST',
      url: '/auth/login',
      body: { email, password: PASSWORD },
    });
    expect(response.statusCode).toBe(204);
    const cookies = parseSetCookies(response);
    const accessToken = cookies.get('access_token')!.value;
    const refreshToken = cookies.get('refresh_token')!.value;
    seenTokens.push(accessToken, refreshToken);
    return { id: user.id, email, accessToken, refreshToken };
  };

  beforeAll(async () => {
    testApp = await createTestApp({
      env: {
        LOGIN_EMAIL_CONFIRMATION_ENABLED: 'false',
        LOGIN_THROTTLE_LIMIT: '1000',
        REFRESH_THROTTLE_LIMIT: '1000',
        THROTTLE_GLOBAL_LIMIT: '1000',
      },
    });
  });

  beforeEach(() => {
    testApp.clock.set(new Date());
  });

  afterAll(async () => {
    if (!testApp) {
      return;
    }
    expectNoSecretsLogged(testApp.logger, [
      ...usedEmails,
      PASSWORD,
      ...seenTokens,
    ]);
    await testApp.close();
  });

  describe('token refresh', () => {
    const refresh = (
      options: {
        cookies?: Record<string, string>;
        headers?: Record<string, string>;
        body?: Record<string, unknown>;
        query?: string;
      } = {},
    ) =>
      testApp.app.inject({
        method: 'POST',
        url: `/auth/refresh${options.query ?? ''}`,
        headers: {
          ...(options.cookies ? { cookie: cookieHeader(options.cookies) } : {}),
          ...options.headers,
        },
        ...(options.body ? { body: options.body } : {}),
      });

    const me = (accessToken: string) =>
      testApp.app.inject({
        method: 'GET',
        url: '/users/me',
        headers: { cookie: cookieHeader({ access_token: accessToken }) },
      });

    const forgeRefresh = (
      userId: string,
      payload: Record<string, unknown> = {},
    ): string => {
      const config = testApp.app.get(ConfigService);
      const iat = Math.floor(testApp.clock.now().getTime() / 1000);
      const token = forgeJwt({
        header: { alg: 'HS256' },
        payload: {
          sub: userId,
          iss: config.get('JWT_ISSUER'),
          aud: config.get('JWT_AUDIENCE'),
          iat,
          exp: iat + 2_592_000,
          token_use: 'refresh',
          ...payload,
        },
        key: config.get('JWT_REFRESH_SECRET'),
      });
      seenTokens.push(token);
      return token;
    };

    const expectInvalidSession = (response: {
      statusCode: number;
      headers: Record<string, unknown>;
      json: () => unknown;
    }) => {
      expect(response.statusCode).toBe(401);
      expect(response.json()).toStrictEqual(INVALID_SESSION);
      expect(response.headers['set-cookie']).toBeUndefined();
    };

    it('should exchange the refresh cookie for a new pair with the sign-in attributes (204)', async () => {
      const user = await signedInUser('refresh-ok');
      testApp.clock.advance(60_000);

      const response = await refresh({
        cookies: { refresh_token: user.refreshToken },
      });

      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');

      const cookies = parseSetCookies(response);
      expect([...cookies.keys()].sort()).toEqual([
        'access_token',
        'refresh_token',
      ]);
      const access = cookies.get('access_token')!;
      const renewed = cookies.get('refresh_token')!;
      seenTokens.push(access.value, renewed.value);

      expect(access.attributes).toStrictEqual({
        httponly: true,
        secure: true,
        samesite: 'Strict',
        path: '/',
        'max-age': '900',
      });
      expect(renewed.attributes).toStrictEqual({
        httponly: true,
        secure: true,
        samesite: 'Strict',
        path: '/auth/refresh',
        'max-age': '2592000',
      });

      const nowSeconds = Math.floor(testApp.clock.now().getTime() / 1000);
      const payload = decodePayload(renewed.value);
      expect(payload).toMatchObject({ sub: user.id, token_use: 'refresh' });
      expect(payload.exp).toBe(nowSeconds + 2_592_000);
      expect(decodePayload(access.value)).toMatchObject({
        sub: user.id,
        token_use: 'access',
        exp: nowSeconds + 900,
      });
    });

    it('should let the new access token work after the old one has expired', async () => {
      const user = await signedInUser('refresh-rotate');
      testApp.clock.advance(16 * 60_000);

      const response = await refresh({
        cookies: { refresh_token: user.refreshToken },
      });
      expect(response.statusCode).toBe(204);
      const newAccess = parseSetCookies(response).get('access_token')!.value;
      seenTokens.push(
        newAccess,
        parseSetCookies(response).get('refresh_token')!.value,
      );

      expect((await me(user.accessToken)).statusCode).toBe(401);
      expect((await me(newAccess)).statusCode).toBe(200);
    });

    it('should ignore a refresh token sent anywhere but its cookie', async () => {
      const user = await signedInUser('refresh-elsewhere');

      const responses = await Promise.all([
        refresh({ body: { refresh_token: user.refreshToken } }),
        refresh({
          query: `?refresh_token=${encodeURIComponent(user.refreshToken)}`,
        }),
        refresh({
          headers: { authorization: `Bearer ${user.refreshToken}` },
        }),
        refresh(),
      ]);

      for (const response of responses) {
        expectInvalidSession(response);
      }
    });

    it('should answer identical 401 bodies for every unusable refresh token', async () => {
      const user = await signedInUser('refresh-bad-tokens');
      const [header, payload, signature] = user.refreshToken.split('.');
      const flipped = payload.startsWith('A')
        ? `B${payload.slice(1)}`
        : `A${payload.slice(1)}`;

      const responses = await Promise.all([
        refresh({ cookies: { refresh_token: user.accessToken } }),
        refresh({
          cookies: { refresh_token: `${header}.${flipped}.${signature}` },
        }),
        refresh({
          cookies: {
            refresh_token: forgeRefresh(user.id, { iss: 'someone-else' }),
          },
        }),
        refresh({
          cookies: {
            refresh_token: forgeRefresh(user.id, { aud: 'someone-else' }),
          },
        }),
      ]);

      for (const response of responses) {
        expectInvalidSession(response);
      }
    });

    it('should accept a forged token only when it is signed exactly like a real one', async () => {
      const user = await signedInUser('refresh-forge-control');

      const response = await refresh({
        cookies: { refresh_token: forgeRefresh(user.id) },
      });

      expect(response.statusCode).toBe(204);
      for (const cookie of parseSetCookies(response).values()) {
        seenTokens.push(cookie.value);
      }
    });

    it('should reject a refresh token once 30 days plus the skew have passed', async () => {
      const user = await signedInUser('refresh-expired');
      testApp.clock.advance((2_592_000 + 31) * 1000);

      expectInvalidSession(
        await refresh({ cookies: { refresh_token: user.refreshToken } }),
      );
    });

    it('should reject the refresh of a user who has been blocked since sign-in', async () => {
      const user = await signedInUser('refresh-blocked');
      await setUserStatus(testApp.app, user.id, UserStatus.Blocked);

      expectInvalidSession(
        await refresh({ cookies: { refresh_token: user.refreshToken } }),
      );
    });
  });

  describe('sign-out', () => {
    const logout = (cookies?: Record<string, string>) =>
      testApp.app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: cookies ? { cookie: cookieHeader(cookies) } : {},
      });

    const expectBothCookiesExpired = (response: LightMyRequestResponse) => {
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect([response.headers['set-cookie']].flat()).toHaveLength(2);

      const cookies = parseSetCookies(response);
      expect([...cookies.keys()].sort()).toEqual([
        'access_token',
        'refresh_token',
      ]);
      for (const [name, path] of [
        ['access_token', '/'],
        ['refresh_token', '/auth/refresh'],
      ]) {
        const { value, attributes } = cookies.get(name)!;
        expect(value).toBe('');
        expect(attributes).toMatchObject({
          httponly: true,
          secure: true,
          samesite: 'Strict',
          path,
        });
        expect(attributes.domain).toBeUndefined();
        const expired =
          attributes['max-age'] === '0' ||
          (typeof attributes.expires === 'string' &&
            new Date(attributes.expires).getTime() < Date.now());
        expect(expired).toBe(true);
      }
    };

    it('should expire both cookies for a signed-in client (204)', async () => {
      const user = await signedInUser('logout-ok');

      expectBothCookiesExpired(
        await logout({
          access_token: user.accessToken,
          refresh_token: user.refreshToken,
        }),
      );
    });

    it('should expire both cookies when no cookie is sent', async () => {
      expectBothCookiesExpired(await logout());
    });

    it('should expire both cookies when the cookies are garbage', async () => {
      expectBothCookiesExpired(
        await logout({ access_token: 'garbage', refresh_token: 'not.a.jwt' }),
      );
    });
  });

  describe('cross-origin requests', () => {
    let testApp: TestApp;
    const usedEmails: string[] = [];
    const csrfRejected = {
      statusCode: 403,
      error: 'Forbidden',
      code: 'csrf_rejected',
      message: 'Request origin is not allowed',
    };
    const postEndpoints: Array<[string, Record<string, unknown>]> = [
      ['/auth/login', { email: 'someone@example.test', password: PASSWORD }],
      [
        '/auth/login/confirm',
        { attemptId: '00000000-0000-4000-8000-000000000000', code: '123456' },
      ],
      [
        '/auth/login/resend',
        { attemptId: '00000000-0000-4000-8000-000000000000' },
      ],
      ['/auth/refresh', {}],
      ['/auth/logout', {}],
    ];

    const post = (
      url: string,
      body: Record<string, unknown>,
      headers: Record<string, string> = {},
    ) => testApp.app.inject({ method: 'POST', url, body, headers });

    beforeAll(async () => {
      testApp = await createTestApp({
        env: {
          LOGIN_EMAIL_CONFIRMATION_ENABLED: 'false',
          CORS_TRUSTED_ORIGINS: 'http://localhost:4200',
          LOGIN_THROTTLE_LIMIT: '1000',
          REFRESH_THROTTLE_LIMIT: '1000',
          THROTTLE_GLOBAL_LIMIT: '1000',
        },
      });
    });

    afterAll(async () => {
      if (!testApp) {
        return;
      }
      expectNoSecretsLogged(testApp.logger, [...usedEmails, PASSWORD]);
      await testApp.close();
    });

    it.each(postEndpoints)(
      'should reject POST %s from a foreign origin (403) with no state change',
      async (url, body) => {
        const response = await post(url, body, {
          origin: 'https://evil.example',
          'x-csrf-protection': '1',
        });

        expect(response.statusCode).toBe(403);
        expect(response.json()).toStrictEqual(csrfRejected);
        expect(response.headers['set-cookie']).toBeUndefined();
      },
    );

    it('should not sign in or log a credential failure for a rejected cross-origin sign-in', async () => {
      const email = uniqueEmail('csrf-login');
      usedEmails.push(email);
      await createUser(testApp.app, {
        email,
        password: PASSWORD,
        status: UserStatus.Active,
      });
      const failedBefore = testApp.logger.lines.filter((line) =>
        line.includes('"login.failed"'),
      ).length;

      const response = await post(
        '/auth/login',
        { email, password: PASSWORD },
        { origin: 'https://evil.example' },
      );

      expect(response.statusCode).toBe(403);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(
        testApp.logger.lines.filter((line) => line.includes('"login.failed"'))
          .length,
      ).toBe(failedBefore);
    });

    it.each(postEndpoints)(
      'should reject POST %s from a trusted origin without X-CSRF-Protection (403)',
      async (url, body) => {
        const response = await post(url, body, {
          origin: 'http://localhost:4200',
        });

        expect(response.statusCode).toBe(403);
        expect(response.json()).toStrictEqual(csrfRejected);
      },
    );

    it('should process a trusted origin that sends X-CSRF-Protection: 1', async () => {
      const headers = {
        origin: 'http://localhost:4200',
        'x-csrf-protection': '1',
      };

      expect((await post('/auth/logout', {}, headers)).statusCode).toBe(204);
      expect((await post('/auth/refresh', {}, headers)).statusCode).toBe(401);
      expect(
        (
          await post(
            '/auth/login',
            { email: 'nobody@example.test', password: PASSWORD },
            headers,
          )
        ).statusCode,
      ).toBe(401);
    });

    it('should process a request without Origin', async () => {
      expect((await post('/auth/logout', {})).statusCode).toBe(204);
      expect((await post('/auth/refresh', {})).statusCode).toBe(401);
    });

    it('should not apply the CSRF check to GET /users/me', async () => {
      const response = await testApp.app.inject({
        method: 'GET',
        url: '/users/me',
        headers: { origin: 'https://evil.example' },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ code: 'invalid_session' });
    });
  });
});
