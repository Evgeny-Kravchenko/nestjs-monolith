import { ExecutionContext, HttpException, Logger } from '@nestjs/common';

import { ConfigService } from '@/core/config/config.service';

import { OriginCsrfGuard } from './origin-csrf.guard';

describe('OriginCsrfGuard', () => {
  const trusted = 'http://localhost:4200,https://app.example.com';
  const rejectedBody = {
    statusCode: 403,
    error: 'Forbidden',
    code: 'csrf_rejected',
    message: 'Request origin is not allowed',
  };

  let guard: OriginCsrfGuard;
  let warnSpy: jest.SpiedFunction<Logger['warn']>;

  const contextFor = (
    headers: Record<string, string>,
    method = 'POST',
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          method,
          id: 'req-1',
          headers: { host: 'api.example.com', ...headers },
        }),
      }),
    }) as unknown as ExecutionContext;

  const rejection = (headers: Record<string, string>): HttpException => {
    try {
      guard.canActivate(contextFor(headers));
    } catch (error) {
      return error as HttpException;
    }
    throw new Error('Expected the guard to reject');
  };

  beforeEach(() => {
    guard = new OriginCsrfGuard({
      get: () => trusted,
    } as unknown as ConfigService);
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should pass a request without Origin', () => {
    expect(guard.canActivate(contextFor({}))).toBe(true);
  });

  it('should pass an Origin whose host equals the Host header', () => {
    expect(
      guard.canActivate(contextFor({ origin: 'https://api.example.com' })),
    ).toBe(true);
  });

  it('should pass a trusted origin that sends X-CSRF-Protection: 1', () => {
    expect(
      guard.canActivate(
        contextFor({
          origin: 'http://localhost:4200',
          'x-csrf-protection': '1',
        }),
      ),
    ).toBe(true);
  });

  it.each([
    ['without the header', {}],
    ['with the header set to 0', { 'x-csrf-protection': '0' }],
  ])(
    'should reject a trusted origin %s with reason missing_header',
    (_case, extra) => {
      const error = rejection({ origin: 'http://localhost:4200', ...extra });

      expect(error.getStatus()).toBe(403);
      expect(error.getResponse()).toStrictEqual(rejectedBody);
      expect(warnSpy).toHaveBeenCalledWith({
        event: 'csrf.rejected',
        reason: 'missing_header',
        requestId: 'req-1',
      });
    },
  );

  it.each([
    'https://evil.example',
    'https://sub.localhost:4200',
    'http://localhost:4201',
    'null',
  ])('should reject the untrusted origin %s even with the header', (origin) => {
    const error = rejection({ origin, 'x-csrf-protection': '1' });

    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toStrictEqual(rejectedBody);
    expect(warnSpy).toHaveBeenCalledWith({
      event: 'csrf.rejected',
      reason: 'untrusted_origin',
      requestId: 'req-1',
    });
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])(
    'should not check a %s request',
    (method) => {
      expect(
        guard.canActivate(
          contextFor({ origin: 'https://evil.example' }, method),
        ),
      ).toBe(true);
    },
  );
});
