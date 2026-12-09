import { DataSource } from 'typeorm';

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
import { forgeJwt, ForgedAlgorithm } from './support/jwt-forge';

const PASSWORD = 'correct horse 42';

const INVALID_SESSION = {
  statusCode: 401,
  error: 'Unauthorized',
  code: 'invalid_session',
  message: 'Session is invalid or has expired',
};

describe('Current user (e2e)', () => {
  let testApp: TestApp;
  const usedEmails: string[] = [];
  const seenTokens: string[] = [];

  const me = (cookies?: Record<string, string>) =>
    testApp.app.inject({
      method: 'GET',
      url: '/users/me',
      headers: cookies ? { cookie: cookieHeader(cookies) } : {},
    });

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

  const forgeAccess = (
    userId: string,
    overrides: {
      alg?: ForgedAlgorithm;
      payload?: Record<string, unknown>;
    } = {},
  ): string => {
    const config = testApp.app.get(ConfigService);
    const iat = Math.floor(testApp.clock.now().getTime() / 1000);
    const token = forgeJwt({
      header: { alg: overrides.alg ?? 'HS256' },
      payload: {
        sub: userId,
        iss: config.get('JWT_ISSUER'),
        aud: config.get('JWT_AUDIENCE'),
        iat,
        exp: iat + 900,
        token_use: 'access',
        ...overrides.payload,
      },
      key: config.get('JWT_ACCESS_SECRET'),
    });
    seenTokens.push(token);
    return token;
  };

  beforeAll(async () => {
    testApp = await createTestApp({
      env: {
        LOGIN_EMAIL_CONFIRMATION_ENABLED: 'false',
        LOGIN_THROTTLE_LIMIT: '1000',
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

  it('should return exactly the id, email and status of the signed-in user (200)', async () => {
    const user = await signedInUser('me-ok');

    const response = await me({ access_token: user.accessToken });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toStrictEqual({
      id: user.id,
      email: user.email,
      status: 'active',
    });
  });

  it('should answer identical 401 bodies for every unusable token', async () => {
    const user = await signedInUser('me-bad-tokens');
    const [header, payload, signature] = user.accessToken.split('.');
    const flipped = payload.startsWith('A')
      ? `B${payload.slice(1)}`
      : `A${payload.slice(1)}`;

    const responses = await Promise.all([
      me(),
      me({ access_token: `${header}.${flipped}.${signature}` }),
      me({ access_token: user.refreshToken }),
      me({ access_token: forgeAccess(user.id, { alg: 'none' }) }),
      me({ access_token: forgeAccess(user.id, { alg: 'HS512' }) }),
      me({
        access_token: forgeAccess(user.id, {
          payload: { iss: 'someone-else' },
        }),
      }),
      me({
        access_token: forgeAccess(user.id, {
          payload: { aud: 'someone-else' },
        }),
      }),
      me({ access_token: forgeAccess(user.id, { payload: { sub: '' } }) }),
    ]);

    for (const response of responses) {
      expect(response.statusCode).toBe(401);
      expect(response.json()).toStrictEqual(INVALID_SESSION);
    }
  });

  it('should accept a forged token only when it is signed exactly like a real one', async () => {
    const user = await signedInUser('me-forge-control');

    const response = await me({ access_token: forgeAccess(user.id) });

    expect(response.statusCode).toBe(200);
  });

  it('should keep accepting the token within the 30-second skew after expiry', async () => {
    const user = await signedInUser('me-skew-ok');
    testApp.clock.advance((900 + 29) * 1000);

    const response = await me({ access_token: user.accessToken });

    expect(response.statusCode).toBe(200);
  });

  it('should reject the token once expiry plus the 30-second skew has passed', async () => {
    const user = await signedInUser('me-expired');
    testApp.clock.advance((900 + 31) * 1000);

    const response = await me({ access_token: user.accessToken });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toStrictEqual(INVALID_SESSION);
  });

  it.each([
    UserStatus.Pending,
    UserStatus.Blocked,
    UserStatus.Deleting,
    UserStatus.Deleted,
  ])(
    'should reject a still-valid token as soon as the user becomes %s',
    async (status) => {
      const user = await signedInUser(`me-${status}`);
      await setUserStatus(testApp.app, user.id, status);

      const response = await me({ access_token: user.accessToken });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toStrictEqual(INVALID_SESSION);
    },
  );

  it('should reject a still-valid token after the user row is deleted', async () => {
    const user = await signedInUser('me-row-deleted');
    await testApp.app
      .get(DataSource)
      .query('DELETE FROM users WHERE id = $1', [user.id]);

    const response = await me({ access_token: user.accessToken });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toStrictEqual(INVALID_SESSION);
  });
});
