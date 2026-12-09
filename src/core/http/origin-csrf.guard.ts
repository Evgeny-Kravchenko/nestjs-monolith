import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import { ConfigService } from '@/core/config/config.service';

import { codedHttpException } from './coded-http.exception';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Browsers always send Origin on cross-origin POSTs, so a request without it is not a forged one
@Injectable()
export class OriginCsrfGuard implements CanActivate {
  private readonly logger = new Logger('Csrf');
  private readonly trustedOrigins: Set<string>;

  constructor(config: ConfigService) {
    this.trustedOrigins = new Set(
      config
        .get('CORS_TRUSTED_ORIGINS')
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const origin = request.headers.origin;
    if (SAFE_METHODS.has(request.method) || origin === undefined) {
      return true;
    }
    if (originHost(origin) === request.headers.host) {
      return true;
    }
    if (!this.trustedOrigins.has(origin)) {
      return this.reject('untrusted_origin', request.id);
    }
    if (request.headers['x-csrf-protection'] !== '1') {
      return this.reject('missing_header', request.id);
    }
    return true;
  }

  private reject(reason: string, requestId: string): never {
    this.logger.warn({ event: 'csrf.rejected', reason, requestId });
    throw codedHttpException(
      HttpStatus.FORBIDDEN,
      'csrf_rejected',
      'Request origin is not allowed',
    );
  }
}

// Scheme is not compared: production is HTTPS-only (research R-6)
function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}
