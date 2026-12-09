# Config Module

A type-safe configuration module that wraps NestJS `@nestjs/config` with Joi validation. Environment variables are validated at application startup, ensuring the app fails fast if required config is missing or invalid.

## Usage

Inject `ConfigService` into any provider:

```typescript
import { Injectable } from '@nestjs/common';
import { ConfigService } from './config/config.service';

@Injectable()
export class MyService {
  constructor(private readonly config: ConfigService) {}

  someMethod() {
    const port = this.config.get('PORT');      // Type-safe, autocomplete works
    const env = this.config.get('NODE_ENV');   // Returns 'development' | 'production'
  }
}
```

## Adding New Options

1. **Define the type** in `config.types.ts`:

```typescript
export interface Config {
  PORT: number;
  NODE_ENV: 'development' | 'production';
  DATABASE_URL: string;  // Add new option here
}
```

2. **Add validation** in `config.validation.ts`:

```typescript
export const configValidationSchema = Joi.object<Config>({
  PORT: Joi.number().port().required(),
  NODE_ENV: Joi.string().valid('development', 'production').required(),
  DATABASE_URL: Joi.string().uri().required(),  // Add validation here
});
```

3. **Set the environment variable** in your `.env` file or environment.

That's it. The new option is now type-safe and validated at startup.

## Registration and Mail Options

Used by user registration (`POST /auth/register`, `/auth/register/confirm`, `/auth/register/resend`).
Keys without a default are required: the app does not boot without them, even when verification is
off, because already-issued verification codes and links must stay confirmable and resendable.

| Key | Default | Purpose |
| --- | --- | --- |
| `REGISTRATION_VERIFICATION_ENABLED` | `false` | Require email verification for new registrations. Affects only registrations made while it is on |
| `REGISTRATION_VERIFICATION_METHOD` | `otp` | `otp` (six-digit code) or `magic_link`. Chosen by the server, never by the client |
| `REGISTRATION_SECRET_KEY` | - | HMAC key (at least 32 characters) for stored codes and link tokens. Rotating it invalidates every outstanding code and link; guests recover through resend |
| `REGISTRATION_MAGIC_LINK_BASE_URL` | `http://localhost:4200/register/confirm` | Frontend page the emailed link points to; the token is appended as `?token=`. Opening it never activates the account |
| `REGISTRATION_THROTTLE_TTL` | `60000` | Registration rate-limit window, in milliseconds |
| `REGISTRATION_THROTTLE_LIMIT` | `5` | Registration requests allowed per client IP per window |
| `SMTP_HOST` | - | SMTP server. Locally `localhost` (Mailpit), or `mailpit` when the backend runs in docker compose |
| `SMTP_PORT` | - | SMTP port (`1025` for Mailpit) |
| `SMTP_SECURE` | `false` | Use implicit TLS (typically port 465) |
| `SMTP_USER` / `SMTP_PASSWORD` | - | SMTP credentials; may be empty for Mailpit |
| `MAIL_FROM` | - | Sender address of verification emails |

## Authentication and CORS Options

Used by sign-in (`POST /auth/login`, `/auth/login/confirm`, `/auth/login/resend`), session
(`POST /auth/refresh`, `/auth/logout`) and the access check on protected routes (`GET /users/me`).
Keys without a default are required: the app does not boot without them. The four keys
`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `LOGIN_CHALLENGE_HMAC_KEY` and `LOG_PSEUDONYM_KEY` must
be at least 32 characters and differ from each other and from `REGISTRATION_SECRET_KEY`.

| Key | Default | Purpose |
| --- | --- | --- |
| `JWT_ACCESS_SECRET` | - | HS256 key for access tokens (15 minutes). Rotating a JWT key signs out everyone holding that token type: every access token stops working at once |
| `JWT_REFRESH_SECRET` | - | HS256 key for refresh tokens (30 days). Rotating a JWT key signs out everyone holding that token type: the only way to cut off every refresh token before it expires |
| `JWT_ISSUER` | - | `iss` claim written into and required from every token |
| `JWT_AUDIENCE` | - | `aud` claim written into and required from every token |
| `LOGIN_CHALLENGE_HMAC_KEY` | - | HMAC key for stored sign-in codes and link tokens. Rotating it invalidates every outstanding sign-in confirmation; users sign in again |
| `LOG_PSEUDONYM_KEY` | - | HMAC key for the pseudonym that stands in for the email address in logs. Rotating it changes every pseudonym, so log entries before and after no longer match |
| `LOGIN_EMAIL_CONFIRMATION_ENABLED` | `false` | Require a second step by email after a correct password |
| `LOGIN_EMAIL_CONFIRMATION_METHOD` | `otp` | `otp` (six-digit code) or `magic_link`. Chosen by the server, never by the client |
| `LOGIN_MAGIC_LINK_BASE_URL` | `http://localhost:4200/login/confirm` | Frontend page the emailed sign-in link points to; the token is appended as the fragment `#token=`, so it never reaches a server log. Opening it never signs in |
| `AUTH_COOKIE_SAMESITE` | `strict` | `SameSite` of the auth cookies: `strict`, or `none` for a frontend on another site. Cookies are always `HttpOnly` and `Secure` |
| `LOGIN_THROTTLE_TTL` | `60000` | Sign-in rate-limit window, in milliseconds |
| `LOGIN_THROTTLE_LIMIT` | `30` | Sign-in requests allowed per client IP per window |
| `REFRESH_THROTTLE_TTL` | `60000` | Token refresh rate-limit window, in milliseconds |
| `REFRESH_THROTTLE_LIMIT` | `30` | Token refresh requests allowed per client IP per window |
| `CORS_TRUSTED_ORIGINS` | development: `http://localhost:4200,http://localhost:5174,http://localhost:8080`; production: none (required) | Comma-separated exact origins (`http(s)://host[:port]`, no `*`, no path) allowed to call the API with cookies. Cross-origin POSTs from them must also send `X-CSRF-Protection: 1` |
