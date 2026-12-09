import { Controller, Get, Req } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { FastifyRequest } from 'fastify';

import { ConfigService } from '@/core/config/config.service';
import { Config } from '@/core/config/config.types';

import { configureHttp } from './configure-http';

@Controller('probe')
class ProbeController {
  @Get()
  cookies(@Req() request: FastifyRequest) {
    return request.cookies;
  }
}

describe('configureHttp', () => {
  const trustedOrigin = 'http://localhost:4200';
  const env: Partial<Record<keyof Config, string>> = {
    COOKIE_SECRET: 'cookie-secret',
    CORS_TRUSTED_ORIGINS: `${trustedOrigin},https://app.example.test`,
  };
  const config = {
    get: (key: keyof Config) => env[key],
  } as unknown as ConfigService;

  let app: NestFastifyApplication;
  let enableCors: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    enableCors = jest.spyOn(app, 'enableCors');

    await configureHttp(app, config);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('should let a route read request cookies', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/probe',
      headers: { cookie: 'sid=abc' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ sid: 'abc' });
  });

  it('should enable CORS for the configured origins with credentials', () => {
    expect(enableCors).toHaveBeenCalledTimes(1);
    const [options] = enableCors.mock.calls[0] as [Record<string, unknown>];
    expect(options.origin).toEqual([trustedOrigin, 'https://app.example.test']);
    expect(options.credentials).toBe(true);
    expect(options.allowedHeaders).toEqual(
      expect.arrayContaining(['Content-Type', 'X-CSRF-Protection']),
    );
  });

  it('should answer a preflight from a trusted origin', async () => {
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/probe',
      headers: {
        origin: trustedOrigin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-csrf-protection',
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(trustedOrigin);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('should not allow a preflight from an untrusted origin', async () => {
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/probe',
      headers: {
        origin: 'https://evil.example.test',
        'access-control-request-method': 'POST',
      },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
