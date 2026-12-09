import { JwtService } from '@nestjs/jwt';

import { ConfigService } from '@/core/config/config.service';

import { FixedClock } from '../../../../test/support/fixed-clock';
import { TokenService } from './token.service';

describe('TokenService', () => {
  const env: Record<string, string> = {
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'r'.repeat(32),
    JWT_ISSUER: 'nestjs-monolith-test',
    JWT_AUDIENCE: 'nestjs-monolith-web-test',
  };
  const config = {
    get: (key: string) => env[key],
  } as unknown as ConfigService;
  const userId = '7d3f6c2a-1b4e-4f5a-9c8d-0e1f2a3b4c5d';
  const start = new Date('2026-12-01T10:00:00.000Z');
  const startSeconds = start.getTime() / 1000;

  const jwt = new JwtService();
  let clock: FixedClock;
  let service: TokenService;

  const decode = (token: string) => {
    const [header, payload] = token.split('.');
    return {
      header: JSON.parse(Buffer.from(header, 'base64url').toString()) as Record<
        string,
        unknown
      >,
      payload: JSON.parse(
        Buffer.from(payload, 'base64url').toString(),
      ) as Record<string, unknown>,
    };
  };

  const signAccess = (
    payload: Record<string, unknown>,
    options: {
      algorithm?: 'HS256' | 'HS512';
      issuer?: string;
      audience?: string;
    } = {},
  ) =>
    jwt.sign(
      {
        sub: userId,
        token_use: 'access',
        iat: startSeconds,
        exp: startSeconds + 900,
        ...payload,
      },
      {
        secret: env.JWT_ACCESS_SECRET,
        algorithm: options.algorithm ?? 'HS256',
        issuer: options.issuer ?? env.JWT_ISSUER,
        audience: options.audience ?? env.JWT_AUDIENCE,
      },
    );

  beforeEach(() => {
    clock = new FixedClock(start);
    service = new TokenService(jwt, config, clock);
  });

  describe('issuePair', () => {
    it('should sign both tokens with HS256 and only the expected claims', async () => {
      const pair = await service.issuePair(userId);

      for (const [token, use, ttl] of [
        [pair.accessToken, 'access', 900],
        [pair.refreshToken, 'refresh', 2_592_000],
      ] as const) {
        const { header, payload } = decode(token);

        expect(header.alg).toBe('HS256');
        expect(payload).toStrictEqual({
          sub: userId,
          iss: env.JWT_ISSUER,
          aud: env.JWT_AUDIENCE,
          iat: startSeconds,
          exp: startSeconds + ttl,
          token_use: use,
        });
      }
    });
  });

  describe('verify', () => {
    it('should accept a fresh token of the expected type', async () => {
      const pair = await service.issuePair(userId);

      await expect(service.verify(pair.accessToken, 'access')).resolves.toEqual(
        { ok: true, userId },
      );
      await expect(
        service.verify(pair.refreshToken, 'refresh'),
      ).resolves.toEqual({ ok: true, userId });
    });

    it.each([
      ['absent', undefined],
      ['empty', ''],
    ])('should report an %s token as missing', async (_name, token) => {
      await expect(service.verify(token, 'access')).resolves.toEqual({
        ok: false,
        category: 'missing',
      });
    });

    it('should report garbage as malformed', async () => {
      await expect(service.verify('not-a-jwt', 'access')).resolves.toEqual({
        ok: false,
        category: 'malformed',
      });
    });

    it('should report a token whose payload is not JSON as malformed', async () => {
      const [header, payload, signature] = (
        await service.issuePair(userId)
      ).accessToken.split('.');

      await expect(
        service.verify(`${header}.A${payload.slice(1)}.${signature}`, 'access'),
      ).resolves.toEqual({ ok: false, category: 'malformed' });
    });

    it('should reject a token of the other type on its signature', async () => {
      const pair = await service.issuePair(userId);

      await expect(
        service.verify(pair.accessToken, 'refresh'),
      ).resolves.toEqual({ ok: false, category: 'signature' });
      await expect(
        service.verify(pair.refreshToken, 'access'),
      ).resolves.toEqual({ ok: false, category: 'signature' });
    });

    it('should reject a correctly signed token whose token_use is the other type', async () => {
      const token = signAccess({ token_use: 'refresh' });

      await expect(service.verify(token, 'access')).resolves.toEqual({
        ok: false,
        category: 'token_use',
      });
    });

    it('should report a token expired by more than the 30-second skew as expired', async () => {
      const pair = await service.issuePair(userId);
      clock.advance((900 + 31) * 1000);

      await expect(service.verify(pair.accessToken, 'access')).resolves.toEqual(
        { ok: false, category: 'expired' },
      );
    });

    it('should still accept a token expired within the 30-second skew', async () => {
      const pair = await service.issuePair(userId);
      clock.advance((900 + 29) * 1000);

      await expect(service.verify(pair.accessToken, 'access')).resolves.toEqual(
        { ok: true, userId },
      );
    });

    it.each([
      ['issuer', { issuer: 'someone-else' }],
      ['audience', { audience: 'someone-else' }],
    ])('should report a wrong %s as claims', async (_name, options) => {
      const token = signAccess({}, options);

      await expect(service.verify(token, 'access')).resolves.toEqual({
        ok: false,
        category: 'claims',
      });
    });

    it('should report an empty subject as claims', async () => {
      const token = signAccess({ sub: '' });

      await expect(service.verify(token, 'access')).resolves.toEqual({
        ok: false,
        category: 'claims',
      });
    });

    it('should reject an unsigned alg none token on its signature', async () => {
      const encode = (value: object) =>
        Buffer.from(JSON.stringify(value)).toString('base64url');
      const token = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
        sub: userId,
        iss: env.JWT_ISSUER,
        aud: env.JWT_AUDIENCE,
        iat: startSeconds,
        exp: startSeconds + 900,
        token_use: 'access',
      })}.`;

      await expect(service.verify(token, 'access')).resolves.toEqual({
        ok: false,
        category: 'signature',
      });
    });

    it('should reject an HS512 token signed with the right key on its signature', async () => {
      const token = signAccess({}, { algorithm: 'HS512' });

      await expect(service.verify(token, 'access')).resolves.toEqual({
        ok: false,
        category: 'signature',
      });
    });
  });
});
