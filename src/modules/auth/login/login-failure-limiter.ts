import { Inject, Injectable } from '@nestjs/common';

import { CLOCK, type Clock } from '@/core/clock/clock';

const FAILURE_LIMIT = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;
const SWEEP_ABOVE_KEYS = 10_000;

export type FailureCheck =
  | { blocked: false }
  | { blocked: true; retryAfterSeconds: number };

// In-memory and per instance; there is deliberately no reset, so a success does not clear failures
@Injectable()
export class LoginFailureLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  get size(): number {
    return this.failures.size;
  }

  check(key: string): FailureCheck {
    const now = this.clock.now().getTime();
    const recent = this.recent(key, now);
    if (recent.length < FAILURE_LIMIT) {
      return { blocked: false };
    }
    // Allowed again once the count falls below the limit, i.e. when this failure leaves the window
    const releasing = recent[recent.length - FAILURE_LIMIT];
    return {
      blocked: true,
      retryAfterSeconds: Math.ceil(
        (releasing + FAILURE_WINDOW_MS - now) / 1000,
      ),
    };
  }

  record(key: string): void {
    const now = this.clock.now().getTime();
    this.failures.set(key, [...this.recent(key, now), now]);
    if (this.failures.size > SWEEP_ABOVE_KEYS) {
      for (const stale of [...this.failures.keys()]) {
        this.recent(stale, now);
      }
    }
  }

  private recent(key: string, now: number): number[] {
    const times = (this.failures.get(key) ?? []).filter(
      (time) => now - time < FAILURE_WINDOW_MS,
    );
    if (times.length === 0) {
      this.failures.delete(key);
    } else {
      this.failures.set(key, times);
    }
    return times;
  }
}
