import { HttpException, HttpStatus } from '@nestjs/common';

// Nest has no built-in 429 exception; a plain HttpException body would lack the `error` field
export class TooManyRequestsException extends HttpException {
  constructor(message: string, retryAfterSeconds?: number) {
    const body = HttpException.createBody(
      message,
      'Too Many Requests',
      HttpStatus.TOO_MANY_REQUESTS,
    );
    super(
      retryAfterSeconds === undefined
        ? body
        : { ...body, retryAfterSeconds: Math.ceil(retryAfterSeconds) },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
