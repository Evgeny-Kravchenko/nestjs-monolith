import { Injectable, Logger } from '@nestjs/common';

import { callDependency } from '@/core/http/dependency-unavailable';
import { UserStatus } from '@/modules/users/user-status.enum';
import { UsersService } from '@/modules/users/users.service';

import { invalidSession } from '../tokens/invalid-session';
import { TokenService } from '../tokens/token.service';
import { TokenPair } from '../tokens/tokens.types';

// Stateless by design: nothing is stored, so a used refresh token stays valid until it expires
@Injectable()
export class SessionService {
  private readonly logger = new Logger('Session');

  constructor(
    private readonly tokenService: TokenService,
    private readonly usersService: UsersService,
  ) {}

  async refresh(
    token: string | undefined,
    requestId?: string,
  ): Promise<TokenPair> {
    const verification = await this.tokenService.verify(token, 'refresh');
    if (!verification.ok) {
      return this.reject(verification.category, requestId);
    }

    const user = await callDependency(this.logger, 'database', () =>
      this.usersService.findStatusById(verification.userId),
    );
    if (!user || user.status !== UserStatus.Active) {
      return this.reject('user_inactive', requestId);
    }

    const pair = await callDependency(this.logger, 'signing', () =>
      this.tokenService.issuePair(user.id),
    );
    this.logger.log({ event: 'refresh.success', userId: user.id, requestId });
    return pair;
  }

  private reject(category: string, requestId: string | undefined): never {
    this.logger.warn({ event: 'refresh.failed', category, requestId });
    throw invalidSession();
  }
}
