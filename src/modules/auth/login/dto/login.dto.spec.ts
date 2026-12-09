import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { LoginDto } from './login.dto';

const PASSWORD = 'any password';

const toDto = (body: Record<string, unknown>): LoginDto =>
  plainToInstance(LoginDto, body);

const failedProperties = async (dto: LoginDto): Promise<string[]> =>
  (await validate(dto)).map((error) => error.property);

// Well-formed address of an exact total length: 64-char local part, 63-char labels
const emailOfLength = (length: number): string => {
  const local = 'l'.repeat(64);
  const fixed = `${'a'.repeat(63)}.${'b'.repeat(63)}`;
  const tld = '.com';
  const filler = length - local.length - 1 - fixed.length - 1 - tld.length;
  return `${local}@${fixed}.${'c'.repeat(filler)}${tld}`;
};

describe('LoginDto', () => {
  describe('email', () => {
    it('should trim and lowercase the email', async () => {
      const dto = toDto({ email: '  User@Example.com ', password: PASSWORD });

      expect(dto.email).toBe('user@example.com');
      await expect(failedProperties(dto)).resolves.toEqual([]);
    });

    it.each([
      ['missing', {}],
      ['malformed', { email: 'not-an-email' }],
      ['not a string', { email: 42 }],
      ['255 characters long', { email: emailOfLength(255) }],
    ])('should reject an email that is %s', async (_name, body) => {
      const dto = toDto({ ...body, password: PASSWORD });

      await expect(failedProperties(dto)).resolves.toEqual(['email']);
    });

    it('should accept an email of 254 characters', async () => {
      const dto = toDto({ email: emailOfLength(254), password: PASSWORD });

      await expect(failedProperties(dto)).resolves.toEqual([]);
    });
  });

  describe('password', () => {
    it.each([
      ['missing', {}],
      ['not a string', { password: 12345678 }],
      ['empty', { password: '' }],
    ])('should reject a password that is %s', async (_name, body) => {
      const dto = toDto({ email: 'user@example.com', ...body });

      await expect(failedProperties(dto)).resolves.toEqual(['password']);
    });

    it('should keep surrounding whitespace in the password', async () => {
      const dto = toDto({ email: 'user@example.com', password: ' P1 ' });

      expect(dto.password).toBe(' P1 ');
      await expect(failedProperties(dto)).resolves.toEqual([]);
    });

    it('should apply no password policy to sign-in input', async () => {
      const dto = toDto({ email: 'user@example.com', password: 'abc' });

      await expect(failedProperties(dto)).resolves.toEqual([]);
    });
  });
});
