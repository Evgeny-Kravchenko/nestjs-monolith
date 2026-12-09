import { Injectable } from '@nestjs/common';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply } from 'fastify';

import { ConfigService } from '@/core/config/config.service';

import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS } from './token.service';
import { TokenPair } from './tokens.types';

export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';

const REFRESH_COOKIE_PATH = '/auth/refresh';

// set and clear share these attributes; a cookie cleared with different ones would survive
@Injectable()
export class AuthCookies {
  constructor(private readonly config: ConfigService) {}

  set(reply: FastifyReply, pair: TokenPair): void {
    reply.setCookie(ACCESS_COOKIE, pair.accessToken, {
      ...this.attributes('/'),
      maxAge: ACCESS_TTL_SECONDS,
    });
    reply.setCookie(REFRESH_COOKIE, pair.refreshToken, {
      ...this.attributes(REFRESH_COOKIE_PATH),
      maxAge: REFRESH_TTL_SECONDS,
    });
  }

  clear(reply: FastifyReply): void {
    reply.clearCookie(ACCESS_COOKIE, this.attributes('/'));
    reply.clearCookie(REFRESH_COOKIE, this.attributes(REFRESH_COOKIE_PATH));
  }

  private attributes(path: string): CookieSerializeOptions {
    return {
      httpOnly: true,
      secure: true,
      sameSite:
        this.config.get('AUTH_COOKIE_SAMESITE') === 'none' ? 'none' : 'strict',
      path,
    };
  }
}
