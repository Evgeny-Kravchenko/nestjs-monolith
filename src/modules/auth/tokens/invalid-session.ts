import { HttpException, HttpStatus } from '@nestjs/common';

import { codedHttpException } from '@/core/http/coded-http.exception';

export function invalidSession(): HttpException {
  return codedHttpException(
    HttpStatus.UNAUTHORIZED,
    'invalid_session',
    'Session is invalid or has expired',
  );
}
