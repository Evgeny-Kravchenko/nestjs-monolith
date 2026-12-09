# Backend Template

NestJS backend project template. HTTP kernel is **Fastify** (`@nestjs/platform-fastify`), not Express — use Fastify plugins and types (`NestFastifyApplication`, `app.register(...)`) in `src/main.ts`. Compression (`@fastify/compress`) and cookies (`@fastify/cookie`) are already registered.

## Scripts

```bash
npm run start:dev    # Development with hot reload
npm run start:prod   # Production
npm run build        # Build
npm run lint         # Lint & fix
npm run test         # Unit tests
npm run test:e2e     # E2E tests
```

## Project Structure

```
src/
├── core/
│   ├── config/      # App configuration (env variables)
│   ├── database/    # TypeORM + PostgreSQL connection
│   ├── health/      # Health check endpoints
│   ├── mail/        # SMTP mail sending (nodemailer)
│   ├── clock/       # Injectable clock
│   ├── throttler/   # Named rate limiters (default, registration)
│   └── app/         # Root module
├── database/        # TypeORM CLI data-source and migrations
├── modules/         # Feature modules (auth, users)
└── main.ts          # Entry point
```

## API

Guest registration (no session; registration never issues tokens):

| Method | Path | Result |
|--------|------|--------|
| `POST` | `/auth/register` | `201` active account (verification off) or `202` pending account + verification email (verification on). Rate-limited per client IP |
| `POST` | `/auth/register/confirm` | `200` account activated; body is `attemptId` + `code`, or `token` from the emailed link |
| `POST` | `/auth/register/resend` | `202` new verification email for a pending account (at most once per 60 s) |

Sign-in and session (tokens travel only in cookies; no response body ever carries a token):

| Method | Path | Result |
|--------|------|--------|
| `POST` | `/auth/login` | `204` signed in, both cookies set (email confirmation off), or `202` with `attemptId` and a code or link emailed (confirmation on). `401 invalid_credentials` is identical for unknown email, wrong password and any non-active account |
| `POST` | `/auth/login/confirm` | `204` signed in, both cookies set; body is `attemptId` + `code`, or `token` from the emailed link. Five wrong codes exhaust the attempt (`429`) |
| `POST` | `/auth/login/resend` | `202` new code or link for an open attempt (at most once per 60 s); the previous secret stops working |
| `POST` | `/auth/refresh` | `204` new token pair from the `refresh_token` cookie only |
| `POST` | `/auth/logout` | `204` both cookies expired in this client; needs no valid token |
| `GET` | `/users/me` | `200` the signed-in user (access cookie required) |

Cookie flow: `access_token` (15 minutes, `Path=/`) and `refresh_token` (30 days, `Path=/auth/refresh`), both `HttpOnly`, `Secure` and `SameSite=Strict` by default, with no `Domain`. A browser client sends requests with credentials and calls `/auth/refresh` when a protected route answers `401`. Because `Secure` is always set, use `https`, or `localhost`, where browsers accept secure cookies over plain http.

Refresh is stateless: nothing is stored per session, so a used or copied refresh token stays valid until it expires, and sign-out clears only this client's cookies. To cut a user off, block the account (every check loads the user's status) or rotate `JWT_REFRESH_SECRET`, which signs out everyone.

Cross-origin frontends: a `POST` whose `Origin` header differs from the API host must come from an origin listed in `CORS_TRUSTED_ORIGINS` and carry `X-CSRF-Protection: 1`, otherwise it gets `403 csrf_rejected`; requests without `Origin` (curl, server-to-server) are not checked. A frontend on another site also needs `AUTH_COOKIE_SAMESITE=none`.

Rate limits: 30 sign-ins and 30 refreshes per client IP per minute, and 5 failed sign-ins per (email, IP) per 15 minutes. A `429` for a waiting period carries a `Retry-After` header and `retryAfterSeconds`. The counters live in process memory: they are per instance and reset on restart, so behind several instances the effective limit multiplies.

With `NODE_ENV=development` the OpenAPI UI is served at `/docs` (JSON at `/docs-json`); it is not served in other environments.

## Configuration

Keys are validated on startup; see `.env.example` for a working set. Registration and mail keys (defaults and meaning in [src/core/config/README.MD](src/core/config/README.MD#registration-and-mail-options)):

- `REGISTRATION_VERIFICATION_ENABLED`, `REGISTRATION_VERIFICATION_METHOD`, `REGISTRATION_SECRET_KEY`, `REGISTRATION_MAGIC_LINK_BASE_URL`, `REGISTRATION_THROTTLE_TTL`, `REGISTRATION_THROTTLE_LIMIT`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`

`REGISTRATION_SECRET_KEY`, `SMTP_HOST`, `SMTP_PORT` and `MAIL_FROM` have no default and are required even when verification is off.

Authentication keys (defaults and meaning in [src/core/config/README.MD](src/core/config/README.MD#authentication-and-cors-options)): six have no default and the app does not boot without them: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `LOGIN_CHALLENGE_HMAC_KEY`, `LOG_PSEUDONYM_KEY`. The four secrets must be at least 32 characters and differ from each other and from `REGISTRATION_SECRET_KEY`. `CORS_TRUSTED_ORIGINS` is also required when `NODE_ENV=production`.

- `LOGIN_EMAIL_CONFIRMATION_ENABLED`, `LOGIN_EMAIL_CONFIRMATION_METHOD`, `LOGIN_MAGIC_LINK_BASE_URL`, `AUTH_COOKIE_SAMESITE`, `LOGIN_THROTTLE_TTL`, `LOGIN_THROTTLE_LIMIT`, `REFRESH_THROTTLE_TTL`, `REFRESH_THROTTLE_LIMIT`, `CORS_TRUSTED_ORIGINS`

## Docker

The backend, Postgres, Mailpit and pgAdmin run on one bridge network (`mnt-network`); the backend reaches the database at host `postgres`, port `5432` (`POSTGRES_HOST` and `POSTGRES_PORT` are overridden in `docker-compose.yml`; everything else comes from `.env`). Postgres data lives in the `postgres_data` volume.

```bash
make run       # docker compose --env-file .env up -d --build: all base services, production image
make run-dev   # adds docker-compose.dev.yml and reads .env.development.local: hot reload, ./src bind-mounted, NODE_ENV=development
```

The dev override replaces `.env` with `.env.development.local` for both the backend and Postgres; `make start|stop|down` and `make start-dev|stop-dev|down-dev` manage each stack.

Migrations are not run by the image. For local dev you can set `POSTGRES_MIGRATIONS_RUN=true` in the env file; otherwise apply them with the `migration:run` npm script from the host against the published Postgres port (the CLI needs ts-node and `src/`, so it cannot run inside the runtime image). The dev override mounts only `./src`; after changing dependencies, rebuild with `--build`.

### Mail (Mailpit)

Verification emails go to Mailpit, a local SMTP catcher: SMTP on port 1025, web UI on http://localhost:8025. It is part of both stacks; to run it alone for a host-side `npm run start:dev`:

```bash
docker compose up -d mailpit
```

Use `SMTP_HOST=localhost` when the backend runs on the host and `SMTP_HOST=mailpit` when it runs in compose; `SMTP_PORT=1025` in both cases.

### pgAdmin

http://localhost:5050 (bound to 127.0.0.1, no login). The `postgres` server and its password are generated from the `POSTGRES_*` values on the first start of an empty `pgadmin_data` volume only; after changing database credentials the volume must be recreated.

### Confirm a magic link locally

The development stack (`make run-dev`, which uses `.env.development.local`) also starts `confirm-page`, a small nginx container that stands in for the frontend: http://localhost:4200/register/confirm. It is development-only and is not part of `make run` or the backend image.

1. In `.env.development.local` set `REGISTRATION_VERIFICATION_ENABLED=true`, `REGISTRATION_VERIFICATION_METHOD=magic_link` and `SMTP_HOST=mailpit`; leave `REGISTRATION_MAGIC_LINK_BASE_URL` at its default (it points at this page).
2. `make run-dev`, then register through `POST /auth/register`.
3. Open Mailpit (http://localhost:8025) and click the link in the email: the page confirms the account once and shows the result.

The same container serves the sign-in link page, http://localhost:4200/login/confirm, and proxies `POST /auth/login/confirm` to the backend, so the cookies are set for `localhost`:

1. In `.env.development.local` set `LOGIN_EMAIL_CONFIRMATION_ENABLED=true`, `LOGIN_EMAIL_CONFIRMATION_METHOD=magic_link` and `SMTP_HOST=mailpit`; leave `LOGIN_MAGIC_LINK_BASE_URL` at its default.
2. `make run-dev`, then sign in through `POST /auth/login`.
3. Click the link in Mailpit: the page reads the token from the URL fragment, removes it from the address bar, signs in once and shows the result. `GET /users/me` in the same browser then answers `200`.

Port 4200 must be free (stop any other dev server using it).

## Database

PostgreSQL and TypeORM are already wired in. Use them for new modules — no extra setup.

- **Local Postgres only:** `docker compose up -d postgres` (image and credentials from `.env` / `.env.example`)
- **Connection:** `DatabaseModule` (`src/core/database`) is imported in `AppModule`
- **Entities:** any `*.entity.ts` under `src/` is auto-loaded
- **Repositories:** `TypeOrmModule.forFeature([YourEntity])` in a feature module, then `@InjectRepository(YourEntity)`
- **Transactions:** `@Transactional()` from `typeorm-transactional` (context is initialized in `main.ts`)
- **Schema:** migrations in `src/database/migrations/`. `POSTGRES_SYNCHRONIZE` is `false` by default — do not rely on auto-sync

```bash
npm run migration:generate   # Generate from entity changes
npm run migration:run        # Apply pending migrations
npm run migration:revert     # Roll back the last migration
npm run migration:show       # List applied / pending
```

CLI uses `src/database/data-source.ts`. At runtime, Nest uses the DataSource from `DatabaseModule`. If `POSTGRES_MIGRATIONS_RUN=true`, pending migrations also run on app start.

## Libraries

| Purpose       | Library                  |
|---------------|--------------------------|
| HTTP          | Fastify (`@nestjs/platform-fastify`) |
| Validation    | Joi                      |
| ORM           | TypeORM (`@nestjs/typeorm`) |
| Database      | PostgreSQL (`pg`)        |
| Password hashing | argon2 (`argon2id`)   |
| Mail          | nodemailer               |
| API docs      | `@nestjs/swagger` (development only) |
| Rate limiting | `@nestjs/throttler`      |

## Core Modules

| Purpose       | Module           |
|---------------|-----------------|
| Configuration | `ConfigModule`  |
| Database      | `DatabaseModule` |
| Health Check  | `HealthModule`  |
| Mail          | `MailModule`    |
| Clock         | `ClockModule`   |
| Rate limiting | `ThrottlerModule` |

## Adding a Module

```bash
nest generate module <name>
nest generate controller <name>
nest generate service <name>
```

## Code Style

- Use `@` aliases for imports (e.g., `@config/config.service`)
- Run `npm run format` before committing
- Follow NestJS module pattern
