import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { MailModule } from '@/core/mail/mail.module';
import { UsersModule } from '@/modules/users/users.module';

import { PasswordHasher } from './crypto/password-hasher';
import { RegistrationChallenge } from './registration/entities/registration-challenge.entity';
import { RegistrationController } from './registration/registration.controller';
import { RegistrationService } from './registration/registration.service';
import { SecretHasher } from './crypto/secret-hasher';

@Module({
  imports: [
    TypeOrmModule.forFeature([RegistrationChallenge]),
    MailModule,
    UsersModule,
  ],
  controllers: [RegistrationController],
  providers: [RegistrationService, PasswordHasher, SecretHasher],
})
export class AuthModule {}
