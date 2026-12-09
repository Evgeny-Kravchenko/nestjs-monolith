import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { FastifyReply } from 'fastify';

// Copies a body's retryAfterSeconds into the Retry-After header; the base filter
// then sends the same status and body the default handler would
@Catch()
export class RetryAfterFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (
        typeof body === 'object' &&
        typeof (body as { retryAfterSeconds?: unknown }).retryAfterSeconds ===
          'number'
      ) {
        const reply = host.getArgByIndex<FastifyReply>(1);
        reply.header(
          'Retry-After',
          String((body as { retryAfterSeconds: number }).retryAfterSeconds),
        );
      }
    }
    super.catch(exception, host);
  }
}
