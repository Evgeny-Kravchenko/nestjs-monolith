import {
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { OriginCsrfGuard } from '@/core/http/origin-csrf.guard';

import { AuthThrottlerGuard } from '../http/auth-throttler.guard';
import { AuthCookies, REFRESH_COOKIE } from '../tokens/auth-cookies';
import { SessionService } from './session.service';

@ApiTags('auth')
@Controller('auth')
@UseGuards(OriginCsrfGuard, AuthThrottlerGuard)
@ApiForbiddenResponse({
  description:
    'Cross-origin request from an untrusted origin or without X-CSRF-Protection',
})
export class SessionController {
  private readonly logger = new Logger('Session');

  constructor(
    private readonly sessionService: SessionService,
    private readonly authCookies: AuthCookies,
  ) {}

  // Only the cookie counts: a token in the body, query, or a header is ignored
  @Post('refresh')
  @HttpCode(HttpStatus.NO_CONTENT)
  @SkipThrottle({ default: true, login: true, registration: true })
  @ApiOperation({
    operationId: 'refreshSession',
    summary: 'Exchange the refresh cookie for a new token pair',
  })
  @ApiCookieAuth('refresh_token')
  @ApiNoContentResponse({ description: 'New pair issued; both cookies set' })
  @ApiUnauthorizedResponse({
    description:
      'Identical for any token failure and for a missing or non-active user',
  })
  @ApiTooManyRequestsResponse({ description: 'Refresh rate limit' })
  @ApiServiceUnavailableResponse({
    description: 'Database or token signing unavailable; no cookie is set',
  })
  async refresh(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    const pair = await this.sessionService.refresh(
      request.cookies?.[REFRESH_COOKIE],
      request.id,
    );
    this.authCookies.set(reply, pair);
  }

  // Needs no valid token: a client with broken or expired cookies must still be able to clear them
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @SkipThrottle({ login: true, registration: true, refresh: true })
  @ApiOperation({
    operationId: 'logout',
    summary: 'Clear both auth cookies in this client (no token required)',
  })
  @ApiNoContentResponse({
    description:
      'Both cookies expired with their original Path, Secure, and SameSite',
  })
  @ApiTooManyRequestsResponse({ description: 'Rate limit' })
  logout(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): void {
    this.authCookies.clear(reply);
    this.logger.log({ event: 'logout', requestId: request.id });
  }
}
