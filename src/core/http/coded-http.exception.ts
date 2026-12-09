import { HttpException, HttpStatus } from '@nestjs/common';
import { STATUS_CODES } from 'node:http';

export function codedHttpException(
  status: HttpStatus,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): HttpException {
  return new HttpException(
    {
      statusCode: status,
      error: STATUS_CODES[status],
      code,
      message,
      ...extra,
    },
    status,
  );
}
