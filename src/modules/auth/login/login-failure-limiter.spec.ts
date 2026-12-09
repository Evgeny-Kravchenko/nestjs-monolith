import { FixedClock } from '../../../../test/support/fixed-clock';
import { LoginFailureLimiter } from './login-failure-limiter';

describe('LoginFailureLimiter', () => {
  const key = '0123456789abcdef:203.0.113.7';
  const minute = 60_000;

  let clock: FixedClock;
  let limiter: LoginFailureLimiter;

  const recordTimes = (count: number, spacingMs = 0): void => {
    for (let failure = 0; failure < count; failure++) {
      limiter.record(key);
      clock.advance(spacingMs);
    }
  };

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-01T10:00:00.000Z'));
    limiter = new LoginFailureLimiter(clock);
  });

  it('should allow a key with no failures', () => {
    expect(limiter.check(key)).toEqual({ blocked: false });
  });

  it('should allow four failures', () => {
    recordTimes(4);

    expect(limiter.check(key)).toEqual({ blocked: false });
  });

  it('should block at five failures until the oldest is 15 minutes old, rounded up', () => {
    recordTimes(5, minute);
    clock.advance(500);

    // The oldest failure is 5 min 0.5 s old: 9 min 59.5 s remain, rounded up to 600 s
    expect(limiter.check(key)).toEqual({
      blocked: true,
      retryAfterSeconds: 600,
    });
  });

  it('should allow again once the oldest of the five leaves the window', () => {
    recordTimes(5, minute);
    clock.advance(10 * minute - 1);
    expect(limiter.check(key)).toMatchObject({ blocked: true });

    clock.advance(1);

    expect(limiter.check(key)).toEqual({ blocked: false });
  });

  it('should keep keys independent', () => {
    recordTimes(5);

    expect(limiter.check('0123456789abcdef:198.51.100.9')).toEqual({
      blocked: false,
    });
    expect(limiter.check('fedcba9876543210:203.0.113.7')).toEqual({
      blocked: false,
    });
  });

  it('should offer no way to reset the count', () => {
    expect('reset' in limiter).toBe(false);
    expect(
      Object.getOwnPropertyNames(LoginFailureLimiter.prototype),
    ).not.toContain('reset');
  });

  it('should drop a key once all its failures are stale', () => {
    recordTimes(3);
    expect(limiter.size).toBe(1);

    clock.advance(15 * minute);
    limiter.check(key);

    expect(limiter.size).toBe(0);
  });

  it('should sweep stale keys when the map grows past its bound', () => {
    for (let index = 0; index < 10_000; index++) {
      limiter.record(`stale-${index}`);
    }
    clock.advance(15 * minute);

    limiter.record('fresh');

    expect(limiter.size).toBe(1);
  });
});
