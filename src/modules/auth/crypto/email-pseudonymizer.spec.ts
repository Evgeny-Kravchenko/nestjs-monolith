import { createHmac } from 'node:crypto';

import { ConfigService } from '@/core/config/config.service';

import { EmailPseudonymizer } from './email-pseudonymizer';

describe('EmailPseudonymizer', () => {
  const key = 'test-log-pseudonym-key-of-32-plus-chars';
  const email = 'alice.smith@example.com';

  const withKey = (value: string) =>
    new EmailPseudonymizer({
      get: (name: string) => (name === 'LOG_PSEUDONYM_KEY' ? value : undefined),
    } as unknown as ConfigService);

  it('should be the first 16 hex chars of HMAC-SHA256 of the email with the key', () => {
    const expected = createHmac('sha256', key)
      .update(email)
      .digest('hex')
      .slice(0, 16);

    expect(withKey(key).pseudonym(email)).toBe(expected);
    expect(withKey(key).pseudonym(email)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('should be deterministic for the same email and key', () => {
    const pseudonymizer = withKey(key);

    expect(pseudonymizer.pseudonym(email)).toBe(pseudonymizer.pseudonym(email));
    expect(withKey(key).pseudonym(email)).toBe(withKey(key).pseudonym(email));
  });

  it('should differ for another key', () => {
    expect(withKey(key).pseudonym(email)).not.toBe(
      withKey('another-log-pseudonym-key-32-plus-chars').pseudonym(email),
    );
  });

  it('should differ for another email', () => {
    const pseudonymizer = withKey(key);

    expect(pseudonymizer.pseudonym(email)).not.toBe(
      pseudonymizer.pseudonym('bob@example.com'),
    );
  });

  it('should never contain the email or its local part', () => {
    const pseudonym = withKey(key).pseudonym(email);

    expect(pseudonym).not.toContain(email);
    expect(pseudonym).not.toContain('alice.smith');
    expect(pseudonym).not.toContain('example.com');
  });
});
