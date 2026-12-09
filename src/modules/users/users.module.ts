import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthTokensModule } from '@/modules/auth/tokens/auth-tokens.module';

import { User } from './user.entity';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

// AuthTokensModule, not AuthModule: AuthModule already imports this module
@Module({
  imports: [TypeOrmModule.forFeature([User]), AuthTokensModule],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
