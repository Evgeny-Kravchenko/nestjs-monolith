import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { AuthCookies } from './auth-cookies';
import { TokenService } from './token.service';

// Separate from AuthModule so UsersModule can use tokens without an AuthModule <-> UsersModule cycle
@Module({
  imports: [JwtModule.register({})],
  providers: [TokenService, AuthCookies],
  exports: [TokenService, AuthCookies],
})
export class AuthTokensModule {}
