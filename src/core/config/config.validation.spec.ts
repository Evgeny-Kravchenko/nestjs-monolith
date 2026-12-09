import { Config } from './config.types';
import { configValidationSchema } from './config.validation';

describe('configValidationSchema', () => {
  const minimalEnv: Record<string, string> = {
    PORT: '3000',
    NODE_ENV: 'development',
    COOKIE_SECRET: 'cookie-secret',
    POSTGRES_HOST: 'localhost',
    POSTGRES_PORT: '5432',
    POSTGRES_USER: 'postgres',
    POSTGRES_PASSWORD: 'postgres',
    POSTGRES_DB: 'app',
    REGISTRATION_SECRET_KEY: 'k'.repeat(32),
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    MAIL_FROM: 'no-reply@localhost',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'r'.repeat(32),
    LOGIN_CHALLENGE_HMAC_KEY: 'c'.repeat(32),
    LOG_PSEUDONYM_KEY: 'p'.repeat(32),
    JWT_ISSUER: 'nestjs-monolith',
    JWT_AUDIENCE: 'nestjs-monolith-web',
  };

  const authSecretKeys = [
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'LOGIN_CHALLENGE_HMAC_KEY',
    'LOG_PSEUDONYM_KEY',
  ];

  const defaultTrustedOrigins =
    'http://localhost:4200,http://localhost:5174,http://localhost:8080';

  const validate = (env: Record<string, string>) =>
    configValidationSchema.validate(env);

  // Joi types `value` as `any` unless the result is narrowed to the success branch
  const validValue = (env: Record<string, string>): Config => {
    const result = validate(env);
    if (result.error) {
      throw result.error;
    }
    return result.value;
  };

  const without = (key: string): Record<string, string> => {
    const env = { ...minimalEnv };
    delete env[key];
    return env;
  };

  it('should accept a minimal valid environment', () => {
    expect(validate(minimalEnv).error).toBeUndefined();
  });

  it('should apply defaults for optional registration and mail keys', () => {
    expect(validValue(minimalEnv)).toMatchObject({
      REGISTRATION_VERIFICATION_ENABLED: false,
      REGISTRATION_VERIFICATION_METHOD: 'otp',
      REGISTRATION_MAGIC_LINK_BASE_URL:
        'http://localhost:4200/register/confirm',
      REGISTRATION_THROTTLE_TTL: 60000,
      REGISTRATION_THROTTLE_LIMIT: 5,
      SMTP_SECURE: false,
    });
  });

  it('should accept empty SMTP credentials', () => {
    const { error } = validate({
      ...minimalEnv,
      SMTP_USER: '',
      SMTP_PASSWORD: '',
    });

    expect(error).toBeUndefined();
  });

  it('should accept magic_link as the verification method', () => {
    const value = validValue({
      ...minimalEnv,
      REGISTRATION_VERIFICATION_METHOD: 'magic_link',
    });

    expect(value.REGISTRATION_VERIFICATION_METHOD).toBe('magic_link');
  });

  it('should reject a secret key shorter than 32 characters', () => {
    const { error } = validate({
      ...minimalEnv,
      REGISTRATION_SECRET_KEY: 'k'.repeat(31),
    });

    expect(error?.message).toContain('REGISTRATION_SECRET_KEY');
  });

  it('should reject an unknown verification method', () => {
    const { error } = validate({
      ...minimalEnv,
      REGISTRATION_VERIFICATION_METHOD: 'sms',
    });

    expect(error?.message).toContain('REGISTRATION_VERIFICATION_METHOD');
  });

  it('should reject a magic link base URL that is not http(s)', () => {
    const { error } = validate({
      ...minimalEnv,
      REGISTRATION_MAGIC_LINK_BASE_URL: 'ftp://example.com/confirm',
    });

    expect(error?.message).toContain('REGISTRATION_MAGIC_LINK_BASE_URL');
  });

  it.each(['REGISTRATION_SECRET_KEY', 'SMTP_HOST', 'SMTP_PORT', 'MAIL_FROM'])(
    'should fail when %s is missing',
    (key: string) => {
      const { error } = validate(without(key));

      expect(error?.message).toBe(`"${key}" is required`);
    },
  );

  describe('authentication options', () => {
    it('should apply defaults for optional authentication keys', () => {
      expect(validValue(minimalEnv)).toMatchObject({
        LOGIN_EMAIL_CONFIRMATION_ENABLED: false,
        LOGIN_EMAIL_CONFIRMATION_METHOD: 'otp',
        LOGIN_MAGIC_LINK_BASE_URL: 'http://localhost:4200/login/confirm',
        AUTH_COOKIE_SAMESITE: 'strict',
        LOGIN_THROTTLE_TTL: 60000,
        LOGIN_THROTTLE_LIMIT: 30,
        REFRESH_THROTTLE_TTL: 60000,
        REFRESH_THROTTLE_LIMIT: 30,
      });
    });

    it.each([...authSecretKeys, 'JWT_ISSUER', 'JWT_AUDIENCE'])(
      'should fail when %s is missing',
      (key: string) => {
        const { error } = validate(without(key));

        expect(error?.message).toBe(`"${key}" is required`);
      },
    );

    it.each([...authSecretKeys, 'JWT_ISSUER', 'JWT_AUDIENCE'])(
      'should fail when %s is empty',
      (key: string) => {
        const { error } = validate({ ...minimalEnv, [key]: '' });

        expect(error?.message).toContain(key);
      },
    );

    it.each(['JWT_ISSUER', 'JWT_AUDIENCE'])(
      'should fail when %s is only whitespace',
      (key: string) => {
        const { error } = validate({ ...minimalEnv, [key]: '   ' });

        expect(error?.message).toContain(key);
      },
    );

    it.each(authSecretKeys)(
      'should reject %s shorter than 32 characters',
      (key: string) => {
        const { error } = validate({ ...minimalEnv, [key]: 'x'.repeat(31) });

        expect(error?.message).toContain(key);
      },
    );

    it('should reject a refresh secret equal to the access secret', () => {
      const shared = 's'.repeat(32);
      const { error } = validate({
        ...minimalEnv,
        JWT_ACCESS_SECRET: shared,
        JWT_REFRESH_SECRET: shared,
      });

      expect(error?.message).toContain('JWT_ACCESS_SECRET');
      expect(error?.message).toContain('JWT_REFRESH_SECRET');
      expect(error?.message).not.toContain(shared);
    });

    it('should reject a login challenge key equal to the registration key', () => {
      const { error } = validate({
        ...minimalEnv,
        LOGIN_CHALLENGE_HMAC_KEY: minimalEnv.REGISTRATION_SECRET_KEY,
      });

      expect(error?.message).toContain('LOGIN_CHALLENGE_HMAC_KEY');
      expect(error?.message).toContain('REGISTRATION_SECRET_KEY');
      expect(error?.message).not.toContain(minimalEnv.REGISTRATION_SECRET_KEY);
    });

    it('should accept magic_link as the login confirmation method', () => {
      const value = validValue({
        ...minimalEnv,
        LOGIN_EMAIL_CONFIRMATION_METHOD: 'magic_link',
      });

      expect(value.LOGIN_EMAIL_CONFIRMATION_METHOD).toBe('magic_link');
    });

    it('should reject an unknown login confirmation method', () => {
      const { error } = validate({
        ...minimalEnv,
        LOGIN_EMAIL_CONFIRMATION_METHOD: 'sms',
      });

      expect(error?.message).toContain('LOGIN_EMAIL_CONFIRMATION_METHOD');
    });

    it('should accept none as the auth cookie SameSite value', () => {
      const value = validValue({ ...minimalEnv, AUTH_COOKIE_SAMESITE: 'none' });

      expect(value.AUTH_COOKIE_SAMESITE).toBe('none');
    });

    it('should reject lax as the auth cookie SameSite value', () => {
      const { error } = validate({
        ...minimalEnv,
        AUTH_COOKIE_SAMESITE: 'lax',
      });

      expect(error?.message).toContain('AUTH_COOKIE_SAMESITE');
    });
  });

  describe('CORS options', () => {
    it('should default the trusted origins to the local frontends in development', () => {
      expect(validValue(minimalEnv).CORS_TRUSTED_ORIGINS).toBe(
        defaultTrustedOrigins,
      );
    });

    it('should require trusted origins in production', () => {
      const { error } = validate({ ...minimalEnv, NODE_ENV: 'production' });

      expect(error?.message).toBe('"CORS_TRUSTED_ORIGINS" is required');
    });

    it('should accept explicit trusted origins in production', () => {
      const origins = 'https://app.example.com,https://admin.example.com:8443';
      const value = validValue({
        ...minimalEnv,
        NODE_ENV: 'production',
        CORS_TRUSTED_ORIGINS: origins,
      });

      expect(value.CORS_TRUSTED_ORIGINS).toBe(origins);
    });

    it.each([
      '*',
      'http://localhost:4200,*',
      'http://localhost:4200/',
      'http://localhost:4200/app',
      'localhost:4200',
      'ftp://localhost:4200',
    ])('should reject %s as trusted origins', (origins: string) => {
      const { error } = validate({
        ...minimalEnv,
        CORS_TRUSTED_ORIGINS: origins,
      });

      expect(error?.message).toContain('CORS_TRUSTED_ORIGINS');
    });
  });
});
