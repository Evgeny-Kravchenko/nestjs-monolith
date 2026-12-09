import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import { callDependency } from '@/core/http/dependency-unavailable';
import { UserStatus } from '@/modules/users/user-status.enum';
import { UsersService } from '@/modules/users/users.service';

import { ACCESS_COOKIE } from './auth-cookies';
import { invalidSession } from './invalid-session';
import { TokenService } from './token.service';

// Re-reads the status on every request so a blocked or deleted user loses access before expiry
@Injectable()
export class AccessTokenGuard implements CanActivate {
  private readonly logger = new Logger('Access');

  constructor(
    private readonly tokenService: TokenService,
    private readonly usersService: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();

    const verification = await this.tokenService.verify(
      request.cookies?.[ACCESS_COOKIE],
      'access',
    );
    if (!verification.ok) {
      return this.reject(verification.category, request.id);
    }

    const user = await callDependency(this.logger, 'database', () =>
      this.usersService.findStatusById(verification.userId),
    );
    if (!user || user.status !== UserStatus.Active) {
      return this.reject('user_inactive', request.id);
    }

    request.userId = user.id;
    return true;
  }

  private reject(category: string, requestId: string): never {
    this.logger.warn({ event: 'access.rejected', category, requestId });
    throw invalidSession();
  }
}
