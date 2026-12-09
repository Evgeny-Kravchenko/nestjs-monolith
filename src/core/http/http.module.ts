import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { OriginCsrfGuard } from './origin-csrf.guard';
import { RetryAfterFilter } from './retry-after.filter';

@Module({
  providers: [
    { provide: APP_FILTER, useClass: RetryAfterFilter },
    OriginCsrfGuard,
  ],
  exports: [OriginCsrfGuard],
})
export class HttpModule {}
