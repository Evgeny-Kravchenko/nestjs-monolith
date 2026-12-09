import type { LightMyRequestResponse } from 'fastify';
import { DataSource, IsNull } from 'typeorm';

import { ConfigService } from '@/core/config/config.service';
import { LoginChallenge } from '@/modules/auth/login/entities/login-challenge.entity';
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

const PASSWORD = 'correct horse 42';

describe('Login (e2e)', () => {
  describe('sign-in without email confirmation', () => {
    let testApp: TestApp;
    const usedEmails: string[] = [];
    const usedPasswords: string[] = [PASSWORD];
    const seenTokens: string[] = [];

    const login = (body: Record<string, unknown>) =>
      testApp.app.inject({ method: 'POST', url: '/auth/login', body });

    const newUser = async (prefix: string, status = UserStatus.Active) => {
      const email = uniqueEmail(prefix);
      usedEmails.push(email);
      const user = await createUser(testApp.app, {
        email,
        password: PASSWORD,
        status,
      });
      return { id: user.id, email };
    };

    const decodePayload = (token: string): Record<string, unknown> =>
      JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString(),
      ) as Record<string, unknown>;

    beforeAll(async () => {
      testApp = await createTestApp({
        env: {
          LOGIN_EMAIL_CONFIRMATION_ENABLED: 'false',
          LOGIN_THROTTLE_LIMIT: '1000',
          THROTTLE_GLOBAL_LIMIT: '1000',
        },
      });
    });

    afterAll(async () => {
      if (!testApp) {
        return;
      }
      expectNoSecretsLogged(testApp.logger, [
        ...usedEmails,
        ...usedPasswords,
        ...seenTokens,
      ]);
      await testApp.close();
    });

    it('should sign an active user in with a normalized email and set both cookies (204)', async () => {
      const user = await newUser('login-ok');

      const response = await login({
        email: `  ${user.email.toUpperCase()} `,
        password: PASSWORD,
      });

      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');

      const cookies = parseSetCookies(response);
      expect([...cookies.keys()].sort()).toEqual([
        'access_token',
        'refresh_token',
      ]);
      const access = cookies.get('access_token')!;
      const refresh = cookies.get('refresh_token')!;
      seenTokens.push(access.value, refresh.value);

      expect(access.attributes).toStrictEqual({
        httponly: true,
        secure: true,
        samesite: 'Strict',
        path: '/',
        'max-age': '900',
      });
      expect(refresh.attributes).toStrictEqual({
        httponly: true,
        secure: true,
        samesite: 'Strict',
        path: '/auth/refresh',
        'max-age': '2592000',
      });

      const config = testApp.app.get(ConfigService);
      const payload = decodePayload(access.value);
      expect(Object.keys(payload).sort()).toEqual(
        ['aud', 'exp', 'iat', 'iss', 'sub', 'token_use'].sort(),
      );
      expect(payload).toMatchObject({
        sub: user.id,
        token_use: 'access',
        iss: config.get('JWT_ISSUER'),
        aud: config.get('JWT_AUDIENCE'),
      });
      expect(Number(payload.exp) - Number(payload.iat)).toBe(900);
    });

    it('should use the password exactly as sent (401 with an added leading space)', async () => {
      const user = await newUser('login-space');

      const response = await login({
        email: user.email,
        password: ` ${PASSWORD}`,
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ code: 'invalid_credentials' });
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('should answer identical 401 bodies for every rejected sign-in, with no cookie', async () => {
      const unknownEmail = uniqueEmail('login-unknown');
      usedEmails.push(unknownEmail);
      const active = await newUser('login-wrong-password');
      const nonActive = await Promise.all(
        [
          UserStatus.Pending,
          UserStatus.Blocked,
          UserStatus.Deleting,
          UserStatus.Deleted,
        ].map((status) => newUser(`login-${status}`, status)),
      );

      const responses = await Promise.all([
        login({ email: unknownEmail, password: PASSWORD }),
        login({ email: active.email, password: `${PASSWORD}-wrong` }),
        ...nonActive.map((user) =>
          login({ email: user.email, password: PASSWORD }),
        ),
      ]);

      expect(responses).toHaveLength(6);
      for (const response of responses) {
        expect(response.statusCode).toBe(401);
        expect(response.headers['set-cookie']).toBeUndefined();
        expect(response.json()).toStrictEqual({
          statusCode: 401,
          error: 'Unauthorized',
          code: 'invalid_credentials',
          message: 'Invalid email or password',
        });
      }
    });

    it.each([
      ['a missing email', { password: PASSWORD }],
      ['a malformed email', { email: 'not-an-email', password: PASSWORD }],
      ['a missing password', { email: 'someone@example.test' }],
    ])('should reject %s (400)', async (_name, body) => {
      const response = await login(body);

      expect(response.statusCode).toBe(400);
      expect(response.headers['set-cookie']).toBeUndefined();
    });
  });

  describe('sign-in with code confirmation', () => {
    let testApp: TestApp;
    const usedEmails: string[] = [];
    const seenSecrets: string[] = [];
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const invalidCode = {
      statusCode: 400,
      error: 'Bad Request',
      message: 'Invalid or expired sign-in code',
    };

    const post = (url: string, body: Record<string, unknown>) =>
      testApp.app.inject({ method: 'POST', url, body });

    const newUser = async (prefix: string, status = UserStatus.Active) => {
      const email = uniqueEmail(prefix);
      usedEmails.push(email);
      const user = await createUser(testApp.app, {
        email,
        password: PASSWORD,
        status,
      });
      return { id: user.id, email };
    };

    const signIn = (email: string) =>
      post('/auth/login', { email, password: PASSWORD });

    const confirm = (attemptId: string, code: string) =>
      post('/auth/login/confirm', { attemptId, code });

    const codeFor = (email: string): string => {
      const code = /\b(\d{6})\b/.exec(
        testApp.mail.lastTo(email)?.text ?? '',
      )?.[1];
      expect(code).toBeDefined();
      seenSecrets.push(code!);
      return code!;
    };

    const wrongCode = (code: string): string =>
      String((Number(code) + 1) % 1_000_000).padStart(6, '0');

    const challenges = () =>
      testApp.app.get(DataSource).getRepository(LoginChallenge);

    const row = (id: string) => challenges().findOneByOrFail({ id });

    // Signs in and returns the attempt id with the code that was emailed for it
    const openAttempt = async (email: string) => {
      const response = await signIn(email);
      expect(response.statusCode).toBe(202);
      const { attemptId } = response.json<{ attemptId: string }>();
      return { attemptId, code: codeFor(email) };
    };

    const rememberCookies = (response: LightMyRequestResponse) => {
      for (const cookie of parseSetCookies(response).values()) {
        seenSecrets.push(cookie.value);
      }
    };

    beforeAll(async () => {
      testApp = await createTestApp({
        env: {
          LOGIN_EMAIL_CONFIRMATION_ENABLED: 'true',
          LOGIN_EMAIL_CONFIRMATION_METHOD: 'otp',
          LOGIN_THROTTLE_LIMIT: '1000',
          THROTTLE_GLOBAL_LIMIT: '1000',
        },
      });
    });

    afterAll(async () => {
      if (!testApp) {
        return;
      }
      const stored = await challenges().find({ select: { secretHash: true } });
      expectNoSecretsLogged(testApp.logger, [
        ...usedEmails,
        PASSWORD,
        ...seenSecrets,
        ...stored.map((challenge) => challenge.secretHash),
      ]);
      await testApp.close();
    });

    it('should answer 202 with the attempt fields, set no cookie, and email a code', async () => {
      const user = await newUser('otp-accepted');

      const response = await signIn(user.email);

      expect(response.statusCode).toBe(202);
      expect(response.headers['set-cookie']).toBeUndefined();
      const body = response.json<{ attemptId: string }>();
      expect(body).toStrictEqual({
        confirmationRequired: true,
        method: 'otp',
        attemptId: expect.stringMatching(uuid) as string,
        expiresInSeconds: 600,
        resendAfterSeconds: 60,
      });

      const mails = testApp.mail.sent.filter((mail) => mail.to === user.email);
      expect(mails).toHaveLength(1);
      const code = codeFor(user.email);
      expect(response.body).not.toContain(code);

      const stored = await row(body.attemptId);
      expect(stored.secretHash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.secretHash).not.toContain(code);
    });

    it('should sign in with the emailed code (204 + cookies) and reach /users/me', async () => {
      const user = await newUser('otp-confirm');
      const { attemptId, code } = await openAttempt(user.email);

      const response = await confirm(attemptId, code);

      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      const cookies = parseSetCookies(response);
      expect([...cookies.keys()].sort()).toEqual([
        'access_token',
        'refresh_token',
      ]);
      rememberCookies(response);
      expect(await row(attemptId)).toMatchObject({
        consumedReason: 'confirmed',
      });

      const me = await testApp.app.inject({
        method: 'GET',
        url: '/users/me',
        headers: {
          cookie: cookieHeader({
            access_token: cookies.get('access_token')!.value,
          }),
        },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json()).toMatchObject({ id: user.id, status: 'active' });

      const reuse = await confirm(attemptId, code);
      expect(reuse.statusCode).toBe(400);
      expect(reuse.json()).toStrictEqual(invalidCode);
    });

    it('should accept the right code after four wrong ones', async () => {
      const user = await newUser('otp-fifth-right');
      const { attemptId, code } = await openAttempt(user.email);

      for (let entry = 0; entry < 4; entry++) {
        expect((await confirm(attemptId, wrongCode(code))).statusCode).toBe(
          400,
        );
      }
      const response = await confirm(attemptId, code);

      expect(response.statusCode).toBe(204);
      rememberCookies(response);
    });

    it('should exhaust the attempt on the fifth wrong code, then answer 429 for the right one', async () => {
      const user = await newUser('otp-exhausted');
      const { attemptId, code } = await openAttempt(user.email);

      const statuses: number[] = [];
      for (let entry = 0; entry < 5; entry++) {
        statuses.push((await confirm(attemptId, wrongCode(code))).statusCode);
      }
      const late = await confirm(attemptId, code);

      expect(statuses).toEqual([400, 400, 400, 400, 400]);
      expect(late.statusCode).toBe(429);
      expect(late.headers['retry-after']).toBeUndefined();
      expect(late.json()).not.toHaveProperty('retryAfterSeconds');
      expect(late.headers['set-cookie']).toBeUndefined();
      expect(await row(attemptId)).toMatchObject({
        attempts: 5,
        consumedReason: 'attempts_exhausted',
      });
    });

    it('should answer 400 for an expired attempt without counting the entry', async () => {
      const user = await newUser('otp-expired');
      const { attemptId, code } = await openAttempt(user.email);
      testApp.clock.advance(10 * 60 * 1000);

      const response = await confirm(attemptId, code);

      expect(response.statusCode).toBe(400);
      expect(response.json()).toStrictEqual(invalidCode);
      expect(await row(attemptId)).toMatchObject({
        attempts: 0,
        consumedAt: null,
      });
    });

    it('should answer 400 for an unknown attempt', async () => {
      const response = await confirm(
        '00000000-0000-4000-8000-000000000000',
        '123456',
      );

      expect(response.statusCode).toBe(400);
      expect(response.json()).toStrictEqual(invalidCode);
    });

    it('should answer the neutral 401 for a non-active user with no mail and no attempt', async () => {
      const user = await newUser('otp-pending', UserStatus.Pending);

      const response = await signIn(user.email);

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ code: 'invalid_credentials' });
      expect(testApp.mail.lastTo(user.email)).toBeUndefined();
      expect(await challenges().countBy({ userId: user.id })).toBe(0);
    });

    it('should consume the attempt and answer 401 when the user was blocked after the 202', async () => {
      const user = await newUser('otp-blocked-later');
      const { attemptId, code } = await openAttempt(user.email);
      await setUserStatus(testApp.app, user.id, UserStatus.Blocked);

      const response = await confirm(attemptId, code);

      expect(response.statusCode).toBe(401);
      expect(response.json()).toStrictEqual({
        statusCode: 401,
        error: 'Unauthorized',
        code: 'invalid_credentials',
        message: 'Invalid email or password',
      });
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(await row(attemptId)).toMatchObject({
        consumedReason: 'user_inactive',
      });
    });

    it('should pause new sign-ins for 60 s, then replace the previous attempt', async () => {
      const user = await newUser('otp-pause');
      const first = await openAttempt(user.email);
      testApp.clock.advance(30_000);

      const paused = await signIn(user.email);

      expect(paused.statusCode).toBe(429);
      const { retryAfterSeconds } = paused.json<{
        retryAfterSeconds: number;
      }>();
      expect(retryAfterSeconds).toBe(30);
      expect(paused.headers['retry-after']).toBe(String(retryAfterSeconds));
      expect(await challenges().countBy({ userId: user.id })).toBe(1);

      testApp.clock.advance(30_000);
      const second = await openAttempt(user.email);

      expect(second.attemptId).not.toBe(first.attemptId);
      expect(await row(first.attemptId)).toMatchObject({
        consumedReason: 'replaced',
      });
      expect((await confirm(first.attemptId, first.code)).statusCode).toBe(400);
    });

    it('should keep the attempt and answer 503 with its fields when the mail fails', async () => {
      const user = await newUser('otp-mail-down');
      testApp.mail.failNext();

      const response = await signIn(user.email);

      expect(response.statusCode).toBe(503);
      expect(response.headers['retry-after']).toBe('60');
      const body = response.json<{ attemptId: string }>();
      expect(body).toMatchObject({
        statusCode: 503,
        confirmationRequired: true,
        method: 'otp',
        attemptId: expect.stringMatching(uuid) as string,
        retryAfterSeconds: 60,
      });
      expect(await row(body.attemptId)).toMatchObject({
        consumedAt: null,
        lastSentAt: testApp.clock.now(),
      });
    });

    it('should let exactly one of two parallel right codes sign in', async () => {
      const user = await newUser('otp-race-right');
      const { attemptId, code } = await openAttempt(user.email);

      const responses = await Promise.all([
        confirm(attemptId, code),
        confirm(attemptId, code),
      ]);
      responses.forEach(rememberCookies);

      expect(responses.map((r) => r.statusCode).sort()).toEqual([204, 400]);
    });

    it('should never count more than five parallel wrong codes', async () => {
      const user = await newUser('otp-race-wrong');
      const { attemptId, code } = await openAttempt(user.email);

      const responses = await Promise.all(
        Array.from({ length: 6 }, () => confirm(attemptId, wrongCode(code))),
      );

      expect(responses.map((r) => r.statusCode).sort()).toEqual([
        400, 400, 400, 400, 400, 429,
      ]);
      expect((await row(attemptId)).attempts).toBe(5);
    });

    it('should leave at most one live attempt after two parallel sign-ins', async () => {
      const user = await newUser('otp-race-signin');
      await openAttempt(user.email);
      testApp.clock.advance(60_000);

      const responses = await Promise.all([
        signIn(user.email),
        signIn(user.email),
      ]);

      for (const response of responses) {
        expect([202, 429]).toContain(response.statusCode);
      }
      expect(
        await challenges().countBy({ userId: user.id, consumedAt: IsNull() }),
      ).toBeLessThanOrEqual(1);
    });

    describe('malformed confirm bodies', () => {
      let attemptId: string;

      beforeAll(async () => {
        const user = await newUser('otp-malformed');
        ({ attemptId } = await openAttempt(user.email));
      });

      it.each([
        [
          'attemptId, code, and token together',
          (id: string) => ({
            attemptId: id,
            code: '123456',
            token: `${id}.${'a'.repeat(43)}`,
          }),
        ],
        ['attemptId without code', (id: string) => ({ attemptId: id })],
        [
          'a non-UUID attemptId',
          () => ({ attemptId: 'not-a-uuid', code: '123456' }),
        ],
        [
          'a 17-character code',
          (id: string) => ({ attemptId: id, code: '1'.repeat(17) }),
        ],
        ['a 129-character token', () => ({ token: 'a'.repeat(129) })],
        ['an empty body', () => ({})],
      ])('should reject %s (400) and change no row', async (_case, body) => {
        const response = await post('/auth/login/confirm', body(attemptId));

        expect(response.statusCode).toBe(400);
        const { message } = response.json<{ message: unknown }>();
        expect(Array.isArray(message)).toBe(true);
        expect((message as string[]).length).toBeGreaterThan(0);
        expect(await row(attemptId)).toMatchObject({
          attempts: 0,
          consumedAt: null,
        });
      });
    });
  });

  describe('sign-in with link confirmation', () => {
    const baseUrl = 'https://app.example.test/login/confirm';
    let testApp: TestApp;
    const usedEmails: string[] = [];
    const seenSecrets: string[] = [];
    const invalidLink = {
      statusCode: 400,
      error: 'Bad Request',
      message: 'Invalid or expired sign-in code',
    };

    const post = (url: string, body: Record<string, unknown>) =>
      testApp.app.inject({ method: 'POST', url, body });

    const newUser = async (prefix: string) => {
      const email = uniqueEmail(prefix);
      usedEmails.push(email);
      const user = await createUser(testApp.app, {
        email,
        password: PASSWORD,
        status: UserStatus.Active,
      });
      return { id: user.id, email };
    };

    const linkFor = (email: string): URL => {
      const href = /(\S+#token=\S+)/.exec(
        testApp.mail.lastTo(email)?.text ?? '',
      )?.[1];
      expect(href).toBeDefined();
      seenSecrets.push(href!);
      const link = new URL(href!);
      seenSecrets.push(link.hash.slice('#token='.length));
      return link;
    };

    const tokenOf = (link: URL): string => link.hash.slice('#token='.length);

    const openAttempt = async (email: string) => {
      const response = await post('/auth/login', { email, password: PASSWORD });
      expect(response.statusCode).toBe(202);
      const { attemptId } = response.json<{ attemptId: string }>();
      return { attemptId, token: tokenOf(linkFor(email)) };
    };

    const confirm = (token: string) => post('/auth/login/confirm', { token });

    const row = (id: string) =>
      testApp.app
        .get(DataSource)
        .getRepository(LoginChallenge)
        .findOneByOrFail({ id });

    const rememberCookies = (response: LightMyRequestResponse) => {
      for (const cookie of parseSetCookies(response).values()) {
        seenSecrets.push(cookie.value);
      }
    };

    beforeAll(async () => {
      testApp = await createTestApp({
        env: {
          LOGIN_EMAIL_CONFIRMATION_ENABLED: 'true',
          LOGIN_EMAIL_CONFIRMATION_METHOD: 'magic_link',
          LOGIN_MAGIC_LINK_BASE_URL: baseUrl,
          LOGIN_THROTTLE_LIMIT: '1000',
          THROTTLE_GLOBAL_LIMIT: '1000',
        },
      });
    });

    afterAll(async () => {
      if (!testApp) {
        return;
      }
      const stored = await testApp.app
        .get(DataSource)
        .getRepository(LoginChallenge)
        .find({ select: { secretHash: true } });
      expectNoSecretsLogged(testApp.logger, [
        ...usedEmails,
        PASSWORD,
        ...seenSecrets,
        ...stored.map((challenge) => challenge.secretHash),
      ]);
      await testApp.close();
    });

    it('should answer 202 for the link method and email a link with the token in the fragment', async () => {
      const user = await newUser('link-accepted');

      const response = await post('/auth/login', {
        email: user.email,
        password: PASSWORD,
      });

      expect(response.statusCode).toBe(202);
      expect(response.headers['set-cookie']).toBeUndefined();
      const body = response.json<{ attemptId: string; method: string }>();
      expect(body.method).toBe('magic_link');

      const link = linkFor(user.email);
      expect(`${link.origin}${link.pathname}`).toBe(baseUrl);
      expect(link.search).toBe('');
      const [id, secret] = tokenOf(link).split('.');
      expect(id).toBe(body.attemptId);
      expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(response.body).not.toContain(secret);
    });

    it('should change nothing on a GET of the link path, then sign in by POSTing the token once', async () => {
      const user = await newUser('link-confirm');
      const { attemptId, token } = await openAttempt(user.email);
      const before = await row(attemptId);

      const opened = await testApp.app.inject({
        method: 'GET',
        url: '/login/confirm',
      });
      expect(opened.statusCode).toBe(404);
      expect(await row(attemptId)).toStrictEqual(before);

      const response = await confirm(token);
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect([...parseSetCookies(response).keys()].sort()).toEqual([
        'access_token',
        'refresh_token',
      ]);
      rememberCookies(response);
      expect(await row(attemptId)).toMatchObject({
        consumedReason: 'confirmed',
      });

      const again = await confirm(token);
      expect(again.statusCode).toBe(400);
      expect(again.json()).toStrictEqual(invalidLink);
    });

    it('should answer 400 for a wrong secret with the right id without counting it', async () => {
      const user = await newUser('link-wrong');
      const { attemptId } = await openAttempt(user.email);

      const response = await confirm(`${attemptId}.${'A'.repeat(43)}`);

      expect(response.statusCode).toBe(400);
      expect(response.json()).toStrictEqual(invalidLink);
      expect(await row(attemptId)).toMatchObject({
        attempts: 0,
        consumedAt: null,
      });
    });

    it('should accept only the new token after a resend', async () => {
      const user = await newUser('link-resend');
      const first = await openAttempt(user.email);
      testApp.clock.advance(60_000);

      const resent = await post('/auth/login/resend', {
        attemptId: first.attemptId,
      });
      expect(resent.statusCode).toBe(202);
      expect(resent.json()).toMatchObject({ method: 'magic_link' });
      const newToken = tokenOf(linkFor(user.email));
      expect(newToken).not.toBe(first.token);

      const old = await confirm(first.token);
      expect(old.statusCode).toBe(400);
      expect(old.json()).toStrictEqual(invalidLink);

      const signedIn = await confirm(newToken);
      expect(signedIn.statusCode).toBe(204);
      rememberCookies(signedIn);
    });
  });

  describe('resend and abuse protection', () => {
    let confirming: TestApp;
    let limited: TestApp;
    const usedEmails: string[] = [];
    const seenSecrets: string[] = [];
    const invalidCode = {
      statusCode: 400,
      error: 'Bad Request',
      message: 'Invalid or expired sign-in code',
    };

    const post = (
      testApp: TestApp,
      url: string,
      body: Record<string, unknown>,
      options: { remoteAddress?: string; cookie?: string } = {},
    ) =>
      testApp.app.inject({
        method: 'POST',
        url,
        body,
        remoteAddress: options.remoteAddress,
        headers: options.cookie ? { cookie: options.cookie } : {},
      });

    const newUser = async (testApp: TestApp, prefix: string) => {
      const email = uniqueEmail(prefix);
      usedEmails.push(email);
      const user = await createUser(testApp.app, {
        email,
        password: PASSWORD,
        status: UserStatus.Active,
      });
      return { id: user.id, email };
    };

    const codeFor = (email: string): string => {
      const code = /\b(\d{6})\b/.exec(
        confirming.mail.lastTo(email)?.text ?? '',
      )?.[1];
      expect(code).toBeDefined();
      seenSecrets.push(code!);
      return code!;
    };

    const wrongCode = (code: string): string =>
      String((Number(code) + 1) % 1_000_000).padStart(6, '0');

    const openAttempt = async (email: string) => {
      const response = await post(confirming, '/auth/login', {
        email,
        password: PASSWORD,
      });
      expect(response.statusCode).toBe(202);
      const { attemptId } = response.json<{ attemptId: string }>();
      return { attemptId, code: codeFor(email) };
    };

    const confirm = (attemptId: string, code: string) =>
      post(confirming, '/auth/login/confirm', { attemptId, code });

    const resend = (body: Record<string, unknown>) =>
      post(confirming, '/auth/login/resend', body);

    const rememberCookies = (response: LightMyRequestResponse) => {
      for (const cookie of parseSetCookies(response).values()) {
        seenSecrets.push(cookie.value);
      }
    };

    const loggedLines = (): string =>
      [...confirming.logger.lines, ...limited.logger.lines].join('\n');

    beforeAll(async () => {
      confirming = await createTestApp({
        env: {
          LOGIN_EMAIL_CONFIRMATION_ENABLED: 'true',
          LOGIN_EMAIL_CONFIRMATION_METHOD: 'otp',
          LOGIN_THROTTLE_LIMIT: '1000',
          THROTTLE_GLOBAL_LIMIT: '1000',
        },
      });
      limited = await createTestApp({
        env: {
          LOGIN_EMAIL_CONFIRMATION_ENABLED: 'false',
          LOGIN_THROTTLE_LIMIT: '3',
          REFRESH_THROTTLE_LIMIT: '3',
          REGISTRATION_THROTTLE_LIMIT: '2',
          THROTTLE_GLOBAL_LIMIT: '1000',
        },
      });
    });

    afterAll(async () => {
      if (confirming && limited) {
        const stored = await confirming.app
          .get(DataSource)
          .getRepository(LoginChallenge)
          .find({ select: { secretHash: true } });
        for (const testApp of [confirming, limited]) {
          expectNoSecretsLogged(testApp.logger, [
            ...usedEmails,
            PASSWORD,
            ...seenSecrets,
            ...stored.map((challenge) => challenge.secretHash),
          ]);
        }
      }
      await confirming?.close();
      await limited?.close();
    });

    describe('resend', () => {
      it('should answer 429 with retry-after before 60 s have passed', async () => {
        const user = await newUser(confirming, 'resend-early');
        const { attemptId } = await openAttempt(user.email);
        confirming.clock.advance(20_000);

        const response = await resend({ attemptId });

        expect(response.statusCode).toBe(429);
        expect(response.json()).toMatchObject({ retryAfterSeconds: 40 });
        expect(response.headers['retry-after']).toBe('40');
      });

      it('should email a new code after 60 s; the old code no longer works', async () => {
        const user = await newUser(confirming, 'resend-ok');
        const first = await openAttempt(user.email);
        confirming.clock.advance(60_000);

        const response = await resend({ attemptId: first.attemptId });

        expect(response.statusCode).toBe(202);
        expect(response.json()).toStrictEqual({
          method: 'otp',
          attemptId: first.attemptId,
          expiresInSeconds: 600,
          resendAfterSeconds: 60,
        });
        const newCode = codeFor(user.email);

        const old = await confirm(first.attemptId, first.code);
        expect(old.statusCode).toBe(400);
        expect(old.json()).toStrictEqual(invalidCode);

        const signedIn = await confirm(first.attemptId, newCode);
        expect(signedIn.statusCode).toBe(204);
        rememberCookies(signedIn);
      });

      it('should answer 429 without retry-after for an exhausted attempt', async () => {
        const user = await newUser(confirming, 'resend-exhausted');
        const { attemptId, code } = await openAttempt(user.email);
        for (let entry = 0; entry < 5; entry++) {
          await confirm(attemptId, wrongCode(code));
        }
        confirming.clock.advance(60_000);

        const response = await resend({ attemptId });

        expect(response.statusCode).toBe(429);
        expect(response.headers['retry-after']).toBeUndefined();
        expect(response.json()).not.toHaveProperty('retryAfterSeconds');
      });

      it('should answer 400 for a confirmed attempt', async () => {
        const user = await newUser(confirming, 'resend-confirmed');
        const { attemptId, code } = await openAttempt(user.email);
        const signedIn = await confirm(attemptId, code);
        rememberCookies(signedIn);
        confirming.clock.advance(60_000);

        const response = await resend({ attemptId });

        expect(response.statusCode).toBe(400);
      });

      it.each([
        ['a missing attemptId', { other: 'x' }],
        ['a non-UUID attemptId', { attemptId: 'not-a-uuid' }],
        ['an empty body', {}],
      ])(
        'should reject %s (400) with field messages and send no mail',
        async (_case, body) => {
          const mailsBefore = confirming.mail.sent.length;

          const response = await resend(body);

          expect(response.statusCode).toBe(400);
          const { message } = response.json<{ message: unknown }>();
          expect(Array.isArray(message)).toBe(true);
          expect((message as string[]).length).toBeGreaterThan(0);
          expect(confirming.mail.sent.length).toBe(mailsBefore);
        },
      );
    });

    describe('failed sign-in limit', () => {
      const remoteAddress = '198.51.100.20';

      it('should answer 429 to the sixth sign-in after five failures, even with the right password', async () => {
        const user = await newUser(confirming, 'limit-known');
        for (let failure = 0; failure < 5; failure++) {
          const response = await post(
            confirming,
            '/auth/login',
            { email: user.email, password: `${PASSWORD}-wrong` },
            { remoteAddress },
          );
          expect(response.statusCode).toBe(401);
        }

        const sixth = await post(
          confirming,
          '/auth/login',
          { email: user.email, password: PASSWORD },
          { remoteAddress },
        );

        expect(sixth.statusCode).toBe(429);
        const { retryAfterSeconds } = sixth.json<{
          retryAfterSeconds: number;
        }>();
        expect(retryAfterSeconds).toBeGreaterThan(0);
        expect(sixth.headers['retry-after']).toBe(String(retryAfterSeconds));
      });

      it('should block an unknown address the same way', async () => {
        const unknown = uniqueEmail('limit-unknown');
        usedEmails.push(unknown);
        const attempt = () =>
          post(
            confirming,
            '/auth/login',
            { email: unknown, password: PASSWORD },
            { remoteAddress },
          );

        const statuses: number[] = [];
        for (let failure = 0; failure < 6; failure++) {
          statuses.push((await attempt()).statusCode);
        }

        expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
      });

      it('should not block the same email from another address', async () => {
        const user = await newUser(confirming, 'limit-other-ip');
        for (let failure = 0; failure < 5; failure++) {
          await post(
            confirming,
            '/auth/login',
            { email: user.email, password: `${PASSWORD}-wrong` },
            { remoteAddress },
          );
        }

        const elsewhere = await post(
          confirming,
          '/auth/login',
          { email: user.email, password: PASSWORD },
          { remoteAddress: '198.51.100.21' },
        );

        expect(elsewhere.statusCode).toBe(202);
        codeFor(user.email);
      });
    });

    describe('request throttles', () => {
      it('should answer the fourth sign-in from one client with 429 before any password check', async () => {
        const remoteAddress = '198.51.100.30';
        const failedBefore = (
          limited.logger.lines.join('\n').match(/"login\.failed"/g) ?? []
        ).length;
        const unknown = uniqueEmail('throttle-login');
        usedEmails.push(unknown);

        const responses: LightMyRequestResponse[] = [];
        for (let request = 0; request < 4; request++) {
          responses.push(
            await post(
              limited,
              '/auth/login',
              { email: unknown, password: PASSWORD },
              { remoteAddress },
            ),
          );
        }

        expect(responses.map((r) => r.statusCode)).toEqual([
          401, 401, 401, 429,
        ]);
        const fourth = responses[3];
        const { retryAfterSeconds } = fourth.json<{
          retryAfterSeconds: number;
        }>();
        expect(fourth.headers['retry-after']).toBe(String(retryAfterSeconds));
        const failedAfter = (
          limited.logger.lines.join('\n').match(/"login\.failed"/g) ?? []
        ).length;
        expect(failedAfter - failedBefore).toBe(3);
      });

      it('should answer the fourth refresh from one client with 429', async () => {
        const remoteAddress = '198.51.100.31';

        const statuses: number[] = [];
        for (let request = 0; request < 4; request++) {
          statuses.push(
            (await post(limited, '/auth/refresh', {}, { remoteAddress }))
              .statusCode,
          );
        }

        expect(statuses).toEqual([401, 401, 401, 429]);
      });

      it('should leave the registration limit and its 429 body unchanged', async () => {
        const remoteAddress = '198.51.100.32';

        const statuses: number[] = [];
        let last: LightMyRequestResponse | undefined;
        for (let request = 0; request < 3; request++) {
          last = await post(limited, '/auth/register', {}, { remoteAddress });
          statuses.push(last.statusCode);
        }

        expect(statuses).toEqual([400, 400, 429]);
        expect(last!.json()).toStrictEqual({
          statusCode: 429,
          error: 'Too Many Requests',
          message: 'Too many requests',
        });
      });
    });

    describe('audit trail', () => {
      it('should log every confirmation event of the remaining paths', async () => {
        const mailDown = await newUser(confirming, 'audit-mail');
        confirming.mail.failNext();
        expect(
          (
            await post(confirming, '/auth/login', {
              email: mailDown.email,
              password: PASSWORD,
            })
          ).statusCode,
        ).toBe(503);

        const blocked = await newUser(confirming, 'audit-inactive');
        const forBlocked = await openAttempt(blocked.email);
        await setUserStatus(confirming.app, blocked.id, UserStatus.Blocked);
        expect(
          (await confirm(forBlocked.attemptId, forBlocked.code)).statusCode,
        ).toBe(401);

        const late = await newUser(confirming, 'audit-expired');
        const forLate = await openAttempt(late.email);
        confirming.clock.advance(10 * 60_000);
        expect(
          (await confirm(forLate.attemptId, forLate.code)).statusCode,
        ).toBe(400);
      });

      it('should log every session event', async () => {
        const remoteAddress = '198.51.100.40';
        const user = await newUser(limited, 'audit-session');

        const signedIn = await post(
          limited,
          '/auth/login',
          { email: user.email, password: PASSWORD },
          { remoteAddress },
        );
        expect(signedIn.statusCode).toBe(204);
        rememberCookies(signedIn);
        const refreshToken = parseSetCookies(signedIn).get('refresh_token')!;

        const refreshed = await post(
          limited,
          '/auth/refresh',
          {},
          {
            remoteAddress,
            cookie: cookieHeader({ refresh_token: refreshToken.value }),
          },
        );
        expect(refreshed.statusCode).toBe(204);
        rememberCookies(refreshed);

        expect(
          (
            await post(
              limited,
              '/auth/refresh',
              {},
              {
                remoteAddress,
                cookie: cookieHeader({ refresh_token: 'garbage' }),
              },
            )
          ).statusCode,
        ).toBe(401);
        expect(
          (await limited.app.inject({ method: 'GET', url: '/users/me' }))
            .statusCode,
        ).toBe(401);
        expect(
          (await post(limited, '/auth/logout', {}, { remoteAddress }))
            .statusCode,
        ).toBe(204);
        expect(
          (
            await limited.app.inject({
              method: 'POST',
              url: '/auth/logout',
              headers: { origin: 'https://evil.example' },
            })
          ).statusCode,
        ).toBe(403);
      });

      it.each([
        'login.success',
        'login.failed',
        'rate_limit.hit',
        'challenge.created',
        'challenge.resent',
        'challenge.confirmed',
        'challenge.wrong_code',
        'challenge.expired',
        'challenge.exhausted',
        'challenge.user_inactive',
        'challenge.mail_failed',
        'refresh.success',
        'refresh.failed',
        'logout',
        'access.rejected',
        'csrf.rejected',
      ])('should have logged %s', (event) => {
        expect(loggedLines()).toContain(`"event":"${event}"`);
      });

      it.each(['ip', 'email_ip', 'refresh'])(
        'should have logged rate_limit.hit for the %s limiter',
        (limiter) => {
          expect(loggedLines()).toContain(`"limiter":"${limiter}"`);
        },
      );
    });
  });
});
