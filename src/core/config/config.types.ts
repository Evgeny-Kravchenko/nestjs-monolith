export interface Config {
  PORT: number;
  NODE_ENV: 'development' | 'production';

  /**
   * Cookie secret
   */
  COOKIE_SECRET: string;

  /**
   * Health check options
   */
  HEALTH_CHECK_ENABLED?: boolean;

  /**
   * Throttler options
   */
  THROTTLE_GLOBAL_TTL?: number;
  THROTTLE_GLOBAL_LIMIT?: number;

  /**
   * PostgreSQL database options
   */
  POSTGRES_HOST: string;
  POSTGRES_PORT: number;
  POSTGRES_USER: string;
  POSTGRES_PASSWORD: string;
  POSTGRES_DB: string;
  POSTGRES_SYNCHRONIZE?: boolean;
  POSTGRES_LOGGING?: boolean;
  POSTGRES_MIGRATIONS_RUN?: boolean;

  /**
   * Registration options
   */
  REGISTRATION_VERIFICATION_ENABLED?: boolean;
  REGISTRATION_VERIFICATION_METHOD?: 'otp' | 'magic_link';
  REGISTRATION_SECRET_KEY: string;
  REGISTRATION_MAGIC_LINK_BASE_URL?: string;
  REGISTRATION_THROTTLE_TTL?: number;
  REGISTRATION_THROTTLE_LIMIT?: number;

  /**
   * Authentication options
   */
  JWT_ACCESS_SECRET: string;
  JWT_REFRESH_SECRET: string;
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
  LOGIN_CHALLENGE_HMAC_KEY: string;
  LOG_PSEUDONYM_KEY: string;
  LOGIN_EMAIL_CONFIRMATION_ENABLED?: boolean;
  LOGIN_EMAIL_CONFIRMATION_METHOD?: 'otp' | 'magic_link';
  LOGIN_MAGIC_LINK_BASE_URL?: string;
  AUTH_COOKIE_SAMESITE?: 'strict' | 'none';
  LOGIN_THROTTLE_TTL?: number;
  LOGIN_THROTTLE_LIMIT?: number;
  REFRESH_THROTTLE_TTL?: number;
  REFRESH_THROTTLE_LIMIT?: number;

  /**
   * CORS options
   */
  CORS_TRUSTED_ORIGINS?: string;

  /**
   * Mail (SMTP) options
   */
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_SECURE?: boolean;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  MAIL_FROM: string;
}
