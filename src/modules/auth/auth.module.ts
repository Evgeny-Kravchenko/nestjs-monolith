import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ConfigService } from '@/core/config/config.service';
import { MailModule } from '@/core/mail/mail.module';
import { UsersModule } from '@/modules/users/users.module';

import { EmailPseudonymizer } from './crypto/email-pseudonymizer';
import { PasswordHasher } from './crypto/password-hasher';
import { LoginChallenge } from './login/entities/login-challenge.entity';
import { LoginController } from './login/login.controller';
import { LoginFailureLimiter } from './login/login-failure-limiter';
import { LoginService } from './login/login.service';
import { RegistrationChallenge } from './registration/entities/registration-challenge.entity';
import { RegistrationController } from './registration/registration.controller';
import { RegistrationService } from './registration/registration.service';
import { LOGIN_SECRET_HASHER, SecretHasher } from './crypto/secret-hasher';
import { AuthTokensModule } from './tokens/auth-tokens.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([RegistrationChallenge, LoginChallenge]),
    MailModule,
    UsersModule,
    AuthTokensModule,
  ],
  controllers: [RegistrationController, LoginController],
  providers: [
    RegistrationService,
    LoginService,
    LoginFailureLimiter,
    PasswordHasher,
    EmailPseudonymizer,
    {
      provide: SecretHasher,
      useFactory: (config: ConfigService) =>
        new SecretHasher(config.get('REGISTRATION_SECRET_KEY')),
      inject: [ConfigService],
    },
    {
      provide: LOGIN_SECRET_HASHER,
      useFactory: (config: ConfigService) =>
        new SecretHasher(config.get('LOGIN_CHALLENGE_HMAC_KEY')),
      inject: [ConfigService],
    },
  ],
})
export class AuthModule {}
