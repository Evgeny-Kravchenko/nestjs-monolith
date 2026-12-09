import { ExecutionContext, Injectable, Logger } from '@nestjs/common';
import {
  ThrottlerGuard,
  ThrottlerLimitDetail,
  ThrottlerRequest,
} from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';

import { TooManyRequestsException } from '@/core/http/too-many-requests.exception';

// Throttled requests never reach the handler, so the guard is the only place to log them
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  private readonly loginLogger = new Logger('Login');
  private readonly sessionLogger = new Logger('Session');

  // The throttler name is known only here, not in throwThrottlingException
  protected async handleRequest(request: ThrottlerRequest): Promise<boolean> {
    try {
      return await super.handleRequest(request);
    } catch (error) {
      if (error instanceof TooManyRequestsException) {
        const { context, throttler } = request;
        const logger =
          context.getClass().name === 'SessionController'
            ? this.sessionLogger
            : this.loginLogger;
        logger.warn({
          event: 'rate_limit.hit',
          limiter: throttler.name === 'refresh' ? 'refresh' : 'ip',
          requestId: context.switchToHttp().getRequest<FastifyRequest>().id,
        });
      }
      throw error;
    }
  }

  // The library's ThrottlerException would answer without the `error` field and retryAfterSeconds
  protected throwThrottlingException(
    _context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    return Promise.reject(
      new TooManyRequestsException(
        'Too many requests',
        detail.timeToBlockExpire,
      ),
    );
  }
}
