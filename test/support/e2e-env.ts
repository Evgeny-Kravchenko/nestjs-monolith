// Runs before each e2e file loads AppModule, because ConfigModule validates the env on import.
// Test-only values for keys required at boot. dotenv never overrides existing variables, so
// these also win over .env; only variables exported in the shell running Jest take precedence.
const requiredTestDefaults: Record<string, string> = {
  REGISTRATION_SECRET_KEY: 'test-secret-key-test-secret-key-0000',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  MAIL_FROM: 'no-reply@example.test',
  JWT_ACCESS_SECRET: 'test-jwt-access-secret-test-jwt-access-0000',
  JWT_REFRESH_SECRET: 'test-jwt-refresh-secret-test-jwt-refresh-0000',
  LOGIN_CHALLENGE_HMAC_KEY: 'test-login-challenge-key-test-login-chal-0000',
  LOG_PSEUDONYM_KEY: 'test-log-pseudonym-key-test-log-pseudonym-0000',
  JWT_ISSUER: 'nestjs-monolith-test',
  JWT_AUDIENCE: 'nestjs-monolith-web-test',
};

for (const [key, value] of Object.entries(requiredTestDefaults)) {
  process.env[key] ??= value;
}

// Jest sets NODE_ENV=test, which the config schema rejects (only development | production)
if (process.env.NODE_ENV === 'test') {
  process.env.NODE_ENV = 'development';
}
