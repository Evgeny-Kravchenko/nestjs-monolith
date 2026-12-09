import { HttpStatus } from '@nestjs/common';
import { codedHttpException } from './coded-http.exception';

describe('codedHttpException', () => {
  it('builds the error envelope with a code', () => {
    const exception = codedHttpException(
      HttpStatus.UNAUTHORIZED,
      'invalid_credentials',
      'Invalid email or password',
    );

    expect(exception.getStatus()).toBe(401);
    expect(exception.getResponse()).toStrictEqual({
      statusCode: 401,
      error: 'Unauthorized',
      code: 'invalid_credentials',
      message: 'Invalid email or password',
    });
  });

  it('merges extra fields into the body', () => {
    const exception = codedHttpException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'mail_unavailable',
      'Try again later',
      { retryAfterSeconds: 60 },
    );

    expect(exception.getStatus()).toBe(503);
    expect(exception.getResponse()).toStrictEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      code: 'mail_unavailable',
      message: 'Try again later',
      retryAfterSeconds: 60,
    });
  });
});
