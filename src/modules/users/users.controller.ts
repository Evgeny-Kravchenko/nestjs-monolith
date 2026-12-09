import { Controller, Get, Logger, UseGuards } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { callDependency } from '@/core/http/dependency-unavailable';
import { AccessTokenGuard } from '@/modules/auth/tokens/access-token.guard';
import { CurrentUserId } from '@/modules/auth/tokens/current-user-id.decorator';
import { invalidSession } from '@/modules/auth/tokens/invalid-session';

import { CurrentUserResponse } from './dto/current-user.response';
import { UsersService } from './users.service';

@ApiTags('users')
@Controller('users')
export class UsersController {
  private readonly logger = new Logger('Access');

  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @UseGuards(AccessTokenGuard)
  @ApiCookieAuth('access_token')
  @ApiOperation({
    operationId: 'getCurrentUser',
    summary: 'The signed-in user',
  })
  @ApiOkResponse({ type: CurrentUserResponse })
  @ApiUnauthorizedResponse({
    description:
      'Missing, invalid, expired, or wrong-type token, or a missing / non-active user',
  })
  @ApiServiceUnavailableResponse({ description: 'Database unavailable' })
  async me(@CurrentUserId() userId: string): Promise<CurrentUserResponse> {
    const user = await callDependency(this.logger, 'database', () =>
      this.usersService.findById(userId),
    );
    // The row can disappear between the access check and this read
    if (!user) {
      throw invalidSession();
    }
    return CurrentUserResponse.from(user);
  }
}
