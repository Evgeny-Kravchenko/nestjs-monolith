import { ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerRequest, ThrottlerStorage } from '@nestjs/throttler';

import { TooManyRequestsException } from '@/core/http/too-many-requests.exception';

import { AuthThrottlerGuard } from './auth-throttler.guard';

// The record type is not exported from the package root
type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

// Exposes the protected request hook under test
class TestableGuard extends AuthThrottlerGuard {
  handle(request: ThrottlerRequest): Promise<boolean> {
    return this.handleRequest(request);
  }
}

describe('AuthThrottlerGuard', () => {
  const ip = '203.0.113.7';

  let storage: { increment: jest.Mock<Promise<ThrottlerStorageRecord>, []> };
  let guard: TestableGuard;
  let warnSpy: jest.SpiedFunction<Logger['warn']>;

  const contextFor = (controller: string): ExecutionContext => {
    const classes: Record<string, new () => object> = {
      [controller]: class {},
    };
    return {
      getClass: () => classes[controller],
      getHandler: () => () => undefined,
      switchToHttp: () => ({
        getRequest: () => ({ ip, id: 'req-1', headers: {} }),
        getResponse: () => ({ header: jest.fn() }),
      }),
    } as unknown as ExecutionContext;
  };

  const requestFor = (
    throttlerName: string,
    controller = 'LoginController',
  ): ThrottlerRequest => ({
    context: contextFor(controller),
    limit: 3,
    ttl: 60_000,
    blockDuration: 60_000,
    throttler: { name: throttlerName, limit: 3, ttl: 60_000 },
    getTracker: () => Promise.resolve(ip),
    generateKey: (_context, tracker, name) => `${name}:${tracker}`,
  });

  const blocked = (timeToBlockExpire: number): ThrottlerStorageRecord => ({
    totalHits: 4,
    timeToExpire: timeToBlockExpire,
    isBlocked: true,
    timeToBlockExpire,
  });

  beforeEach(async () => {
    storage = { increment: jest.fn<Promise<ThrottlerStorageRecord>, []>() };
    guard = new TestableGuard(
      [],
      storage as unknown as ThrottlerStorage,
      new Reflector(),
    );
    await guard.onModuleInit();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should let a request under the limit through without logging', async () => {
    storage.increment.mockResolvedValue({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });

    await expect(guard.handle(requestFor('login'))).resolves.toBe(true);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('should answer 429 with retryAfterSeconds from the block expiry', async () => {
    storage.increment.mockResolvedValue(blocked(42));

    const error = await guard
      .handle(requestFor('login'))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TooManyRequestsException);
    expect((error as TooManyRequestsException).getResponse()).toStrictEqual({
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Too many requests',
      retryAfterSeconds: 42,
    });
  });

  it.each([
    ['login', 'LoginController', 'ip'],
    ['default', 'LoginController', 'ip'],
    ['refresh', 'SessionController', 'refresh'],
    ['default', 'SessionController', 'ip'],
  ])(
    'should log rate_limit.hit for the %s throttler on %s as limiter %s, without the IP',
    async (throttler, controller, limiter) => {
      storage.increment.mockResolvedValue(blocked(10));

      await guard.handle(requestFor(throttler, controller)).catch(() => {});

      expect(warnSpy).toHaveBeenCalledWith({
        event: 'rate_limit.hit',
        limiter,
        requestId: 'req-1',
      });
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(ip);
    },
  );
});
