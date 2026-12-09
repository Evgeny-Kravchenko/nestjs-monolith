import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { RetryAfterFilter } from './retry-after.filter';

@Module({
  providers: [{ provide: APP_FILTER, useClass: RetryAfterFilter }],
})
export class HttpModule {}
