import fastifyCookie from '@fastify/cookie';
import { NestFastifyApplication } from '@nestjs/platform-fastify';

import { ConfigService } from '@/core/config/config.service';

export async function configureHttp(
  app: NestFastifyApplication,
  config: ConfigService,
): Promise<void> {
  await app.register(fastifyCookie, {
    secret: config.get('COOKIE_SECRET'),
  });

  app.enableCors({
    origin: config
      .get('CORS_TRUSTED_ORIGINS')
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
    allowedHeaders: ['Content-Type', 'X-CSRF-Protection'],
    preflightContinue: false,
    optionsSuccessStatus: 204,
  });
}
