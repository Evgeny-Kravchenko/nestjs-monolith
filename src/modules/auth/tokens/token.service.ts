import { Inject, Injectable } from '@nestjs/common';
import {
  JsonWebTokenError,
  JwtService,
  NotBeforeError,
  TokenExpiredError,
} from '@nestjs/jwt';

import { CLOCK, type Clock } from '@/core/clock/clock';
import { ConfigService } from '@/core/config/config.service';

import {
  TokenFailureCategory,
  TokenPair,
  TokenUse,
  TokenVerification,
} from './tokens.types';

export const ACCESS_TTL_SECONDS = 900;
export const REFRESH_TTL_SECONDS = 2_592_000;
export const CLOCK_SKEW_SECONDS = 30;

const ALGORITHM = 'HS256';

const SIGNATURE_ERRORS = new Set([
  'invalid signature',
  'invalid algorithm',
  'jwt signature is required',
]);

interface TokenClaims {
  sub?: unknown;
  iat?: unknown;
  token_use?: unknown;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async issuePair(userId: string): Promise<TokenPair> {
    const [accessToken, refreshToken] = await Promise.all([
      this.sign(userId, 'access', ACCESS_TTL_SECONDS),
      this.sign(userId, 'refresh', REFRESH_TTL_SECONDS),
    ]);
    return { accessToken, refreshToken };
  }

  async verify(
    token: string | undefined,
    use: TokenUse,
  ): Promise<TokenVerification> {
    if (!token) {
      return failure('missing');
    }

    let claims: TokenClaims;
    try {
      claims = await this.jwt.verifyAsync<TokenClaims>(token, {
        secret: this.secretFor(use),
        algorithms: [ALGORITHM],
        issuer: this.config.get('JWT_ISSUER'),
        audience: this.config.get('JWT_AUDIENCE'),
        clockTolerance: CLOCK_SKEW_SECONDS,
        clockTimestamp: this.nowSeconds(),
      });
    } catch (error) {
      return failure(categorize(error));
    }

    if (
      typeof claims.sub !== 'string' ||
      claims.sub.length === 0 ||
      typeof claims.iat !== 'number'
    ) {
      return failure('claims');
    }
    if (claims.token_use !== use) {
      return failure('token_use');
    }
    return { ok: true, userId: claims.sub };
  }

  // iat and exp come from the injected clock so expiry and skew are testable without sleeping
  private sign(userId: string, use: TokenUse, ttl: number): Promise<string> {
    const iat = this.nowSeconds();
    return this.jwt.signAsync(
      { sub: userId, token_use: use, iat, exp: iat + ttl },
      {
        secret: this.secretFor(use),
        algorithm: ALGORITHM,
        issuer: this.config.get('JWT_ISSUER'),
        audience: this.config.get('JWT_AUDIENCE'),
      },
    );
  }

  private secretFor(use: TokenUse): string {
    return this.config.get(
      use === 'access' ? 'JWT_ACCESS_SECRET' : 'JWT_REFRESH_SECRET',
    );
  }

  private nowSeconds(): number {
    return Math.floor(this.clock.now().getTime() / 1000);
  }
}

function failure(category: TokenFailureCategory): TokenVerification {
  return { ok: false, category };
}

function categorize(error: unknown): TokenFailureCategory {
  if (error instanceof TokenExpiredError) {
    return 'expired';
  }
  if (error instanceof NotBeforeError) {
    return 'claims';
  }
  // jsonwebtoken lets the JSON.parse error of an undecodable payload through unwrapped
  if (error instanceof SyntaxError) {
    return 'malformed';
  }
  if (!(error instanceof JsonWebTokenError)) {
    throw error;
  }
  if (SIGNATURE_ERRORS.has(error.message)) {
    return 'signature';
  }
  if (
    error.message.startsWith('jwt issuer invalid') ||
    error.message.startsWith('jwt audience invalid')
  ) {
    return 'claims';
  }
  return 'malformed';
}
