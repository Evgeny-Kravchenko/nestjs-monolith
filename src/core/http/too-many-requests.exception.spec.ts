import { TooManyRequestsException } from './too-many-requests.exception';

describe('TooManyRequestsException', () => {
  it('keeps the plain 429 body without a wait time', () => {
    const exception = new TooManyRequestsException('x');

    expect(exception.getStatus()).toBe(429);
    expect(exception.getResponse()).toStrictEqual({
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'x',
    });
  });

  it('adds retryAfterSeconds rounded up to whole seconds', () => {
    const exception = new TooManyRequestsException('x', 12.2);

    expect(exception.getResponse()).toStrictEqual({
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'x',
      retryAfterSeconds: 13,
    });
  });
});
