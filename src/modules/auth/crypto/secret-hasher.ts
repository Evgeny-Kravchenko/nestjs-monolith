import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

// One instance per key: registration and login digests must never share a key
export const LOGIN_SECRET_HASHER = Symbol('LOGIN_SECRET_HASHER');

export class SecretHasher {
  constructor(private readonly key: string) {}

  generateCode(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  generateToken(): string {
    return randomBytes(32).toString('base64url');
  }

  // Bound to the attempt so equal codes of two attempts never share a digest
  digestCode(attemptId: string, code: string): string {
    return this.hmac(`${attemptId}:${code}`);
  }

  digestToken(token: string): string {
    return this.hmac(token);
  }

  matches(expectedHex: string, actualHex: string): boolean {
    const expected = Buffer.from(expectedHex);
    const actual = Buffer.from(actualHex);
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    );
  }

  private hmac(input: string): string {
    return createHmac('sha256', this.key).update(input).digest('hex');
  }
}
