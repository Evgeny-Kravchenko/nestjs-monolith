import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { OriginCsrfGuard } from '@/core/http/origin-csrf.guard';
import { UsersController } from '@/modules/users/users.controller';
import { UsersService } from '@/modules/users/users.service';

import { AuthThrottlerGuard } from './http/auth-throttler.guard';
import { LoginController } from './login/login.controller';
import { LoginService } from './login/login.service';
import { SessionController } from './session/session.controller';
import { SessionService } from './session/session.service';
import { AccessTokenGuard } from './tokens/access-token.guard';
import { AuthCookies } from './tokens/auth-cookies';

describe('Auth OpenAPI document', () => {
  let app: NestFastifyApplication;
  let document: OpenAPIObject;

  beforeAll(async () => {
    const allow = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [LoginController, SessionController, UsersController],
      providers: [
        { provide: LoginService, useValue: {} },
        { provide: SessionService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: AuthCookies, useValue: {} },
      ],
    })
      .overrideGuard(OriginCsrfGuard)
      .useValue(allow)
      .overrideGuard(AuthThrottlerGuard)
      .useValue(allow)
      .overrideGuard(AccessTokenGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    await app.init();
    document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    [
      'post',
      '/auth/login',
      'login',
      ['202', '204', '400', '401', '403', '429', '503'],
    ],
    [
      'post',
      '/auth/login/confirm',
      'confirmLogin',
      ['204', '400', '401', '403', '429', '503'],
    ],
    [
      'post',
      '/auth/login/resend',
      'resendLoginConfirmation',
      ['202', '400', '403', '429', '503'],
    ],
    [
      'post',
      '/auth/refresh',
      'refreshSession',
      ['204', '401', '403', '429', '503'],
    ],
    ['post', '/auth/logout', 'logout', ['204', '403', '429']],
    ['get', '/users/me', 'getCurrentUser', ['200', '401', '503']],
  ] as const)(
    'should document %s %s as %s with the contract statuses',
    (method, path, operationId, statuses) => {
      const operation = document.paths[path]?.[method];

      expect(operation?.operationId).toBe(operationId);
      expect(Object.keys(operation?.responses ?? {}).sort()).toEqual(statuses);
    },
  );

  it('should document only the contract methods on each path', () => {
    const methods = Object.fromEntries(
      Object.entries(document.paths).map(([path, item]) => [
        path,
        Object.keys(item).filter((key) => key !== 'parameters'),
      ]),
    );

    expect(methods).toEqual({
      '/auth/login': ['post'],
      '/auth/login/confirm': ['post'],
      '/auth/login/resend': ['post'],
      '/auth/refresh': ['post'],
      '/auth/logout': ['post'],
      '/users/me': ['get'],
    });
  });
});
