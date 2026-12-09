import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { CLOCK } from '@/core/clock/clock';
import { ConfigService } from '@/core/config/config.service';

import { User } from './user.entity';
import { UsersController } from './users.controller';
import { UsersModule } from './users.module';
import { UsersService } from './users.service';

// Stands in for the app's global ConfigModule and ClockModule
@Global()
@Module({
  providers: [
    { provide: ConfigService, useValue: { get: () => undefined } },
    { provide: CLOCK, useValue: { now: () => new Date() } },
  ],
  exports: [ConfigService, CLOCK],
})
class GlobalStubsModule {}

describe('UsersModule', () => {
  it('should export UsersService wired to the User repository and serve UsersController', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [GlobalStubsModule, UsersModule],
    })
      .overrideProvider(getRepositoryToken(User))
      .useValue({})
      .compile();

    expect(moduleRef.get(UsersService)).toBeInstanceOf(UsersService);
    expect(moduleRef.get(UsersController)).toBeInstanceOf(UsersController);
  });
});
