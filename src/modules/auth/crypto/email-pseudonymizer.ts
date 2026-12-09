import { createHmac } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { ConfigService } from '@/core/config/config.service';

// Lets log lines correlate attempts on one address without ever carrying the address
@Injectable()
export class EmailPseudonymizer {
  private readonly key: string;

  constructor(config: ConfigService) {
    this.key = config.get('LOG_PSEUDONYM_KEY');
  }

  pseudonym(normalizedEmail: string): string {
    return createHmac('sha256', this.key)
      .update(normalizedEmail)
      .digest('hex')
      .slice(0, 16);
  }
}
