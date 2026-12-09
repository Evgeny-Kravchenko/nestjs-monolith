import { ConfigService } from '@/core/config/config.service';

import { throttlerOptions } from './throttler-options';

describe('throttlerOptions', () => {
  const configWith = (values: Record<string, unknown>): ConfigService =>
    ({ get: (key: string) => values[key] }) as unknown as ConfigService;

  it('should return the default, registration, login, and refresh throttlers from config', () => {
    const options = throttlerOptions(
      configWith({
        THROTTLE_GLOBAL_TTL: 10000,
        THROTTLE_GLOBAL_LIMIT: 10,
        REGISTRATION_THROTTLE_TTL: 60000,
        REGISTRATION_THROTTLE_LIMIT: 5,
        LOGIN_THROTTLE_TTL: 60000,
        LOGIN_THROTTLE_LIMIT: 30,
        REFRESH_THROTTLE_TTL: 60000,
        REFRESH_THROTTLE_LIMIT: 30,
      }),
    );

    expect(options).toEqual([
      { name: 'default', ttl: 10000, limit: 10 },
      { name: 'registration', ttl: 60000, limit: 5 },
      { name: 'login', ttl: 60000, limit: 30 },
      { name: 'refresh', ttl: 60000, limit: 30 },
    ]);
  });

  // Overrides arrive as strings (env files, the e2e config override)
  it('should coerce string values to numbers', () => {
    const options = throttlerOptions(
      configWith({
        THROTTLE_GLOBAL_TTL: '2000',
        THROTTLE_GLOBAL_LIMIT: '1000',
        REGISTRATION_THROTTLE_TTL: '30000',
        REGISTRATION_THROTTLE_LIMIT: '3',
        LOGIN_THROTTLE_TTL: '15000',
        LOGIN_THROTTLE_LIMIT: '4',
        REFRESH_THROTTLE_TTL: '20000',
        REFRESH_THROTTLE_LIMIT: '6',
      }),
    );

    expect(options).toEqual([
      { name: 'default', ttl: 2000, limit: 1000 },
      { name: 'registration', ttl: 30000, limit: 3 },
      { name: 'login', ttl: 15000, limit: 4 },
      { name: 'refresh', ttl: 20000, limit: 6 },
    ]);
  });
});
