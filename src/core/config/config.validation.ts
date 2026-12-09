import Joi from 'joi';

import { Config } from './config.types';

const DEVELOPMENT_TRUSTED_ORIGINS =
  'http://localhost:4200,http://localhost:5174,http://localhost:8080';

const DISTINCT_SECRET_KEYS = [
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'LOGIN_CHALLENGE_HMAC_KEY',
  'LOG_PSEUDONYM_KEY',
  'REGISTRATION_SECRET_KEY',
] as const;

const isExactOrigin = (entry: string): boolean => {
  try {
    const url = new URL(entry);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.origin === entry
    );
  } catch {
    return false;
  }
};

const validateTrustedOrigins = (value: string): string => {
  if (!value.split(',').every((entry) => isExactOrigin(entry.trim()))) {
    throw new Error('it must be a comma-separated list of http(s) origins');
  }
  return value;
};

// Error names the keys only: the values are secrets and the message reaches the boot log
const validateDistinctSecrets = (value: Config): Config => {
  for (const [i, first] of DISTINCT_SECRET_KEYS.entries()) {
    for (const second of DISTINCT_SECRET_KEYS.slice(i + 1)) {
      if (value[first] === value[second]) {
        throw new Error(`${first} and ${second} must be different`);
      }
    }
  }
  return value;
};

export const configValidationSchema = Joi.object<Config>({
  PORT: Joi.number().port().required(),
  NODE_ENV: Joi.string().valid('development', 'production').required(),

  /**
   * Cookie secret
   */
  COOKIE_SECRET: Joi.string().required(),

  /**
   * Health check options
   */
  HEALTH_CHECK_ENABLED: Joi.boolean().optional().default(false),

  /**
   * Throttler options
   */
  THROTTLE_GLOBAL_TTL: Joi.number().optional().default(10000),
  THROTTLE_GLOBAL_LIMIT: Joi.number().optional().default(10),

  /**
   * PostgreSQL database options
   */
  POSTGRES_HOST: Joi.string().hostname().required(),
  POSTGRES_PORT: Joi.number().port().required(),
  POSTGRES_USER: Joi.string().required(),
  POSTGRES_PASSWORD: Joi.string().required(),
  POSTGRES_DB: Joi.string().required(),
  POSTGRES_SYNCHRONIZE: Joi.boolean().optional().default(false),
  POSTGRES_LOGGING: Joi.boolean().optional().default(false),
  POSTGRES_MIGRATIONS_RUN: Joi.boolean().optional().default(false),

  /**
   * Registration options
   */
  REGISTRATION_VERIFICATION_ENABLED: Joi.boolean().optional().default(false),
  REGISTRATION_VERIFICATION_METHOD: Joi.string()
    .valid('otp', 'magic_link')
    .optional()
    .default('otp'),
  REGISTRATION_SECRET_KEY: Joi.string().min(32).required(),
  REGISTRATION_MAGIC_LINK_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional()
    .default('http://localhost:4200/register/confirm'),
  REGISTRATION_THROTTLE_TTL: Joi.number().optional().default(60000),
  REGISTRATION_THROTTLE_LIMIT: Joi.number().optional().default(5),

  /**
   * Authentication options
   */
  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_REFRESH_SECRET: Joi.string().min(32).required(),
  JWT_ISSUER: Joi.string().trim().min(1).required(),
  JWT_AUDIENCE: Joi.string().trim().min(1).required(),
  LOGIN_CHALLENGE_HMAC_KEY: Joi.string().min(32).required(),
  LOG_PSEUDONYM_KEY: Joi.string().min(32).required(),
  LOGIN_EMAIL_CONFIRMATION_ENABLED: Joi.boolean().optional().default(false),
  LOGIN_EMAIL_CONFIRMATION_METHOD: Joi.string()
    .valid('otp', 'magic_link')
    .optional()
    .default('otp'),
  LOGIN_MAGIC_LINK_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional()
    .default('http://localhost:4200/login/confirm'),
  AUTH_COOKIE_SAMESITE: Joi.string()
    .valid('strict', 'none')
    .optional()
    .default('strict'),
  LOGIN_THROTTLE_TTL: Joi.number().optional().default(60000),
  LOGIN_THROTTLE_LIMIT: Joi.number().optional().default(30),
  REFRESH_THROTTLE_TTL: Joi.number().optional().default(60000),
  REFRESH_THROTTLE_LIMIT: Joi.number().optional().default(30),

  /**
   * CORS options
   */
  CORS_TRUSTED_ORIGINS: Joi.string()
    .custom(validateTrustedOrigins)
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required(),
      otherwise: Joi.optional().default(DEVELOPMENT_TRUSTED_ORIGINS),
    }),

  /**
   * Mail (SMTP) options
   */
  SMTP_HOST: Joi.string().hostname().required(),
  SMTP_PORT: Joi.number().port().required(),
  SMTP_SECURE: Joi.boolean().optional().default(false),
  // Empty values are allowed: local interceptors such as Mailpit need no credentials
  SMTP_USER: Joi.string().allow('').optional(),
  SMTP_PASSWORD: Joi.string().allow('').optional(),
  MAIL_FROM: Joi.string().required(),
}).custom(validateDistinctSecrets);
