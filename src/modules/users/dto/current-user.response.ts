import { ApiProperty } from '@nestjs/swagger';

import { User } from '../user.entity';
import { UserStatus } from '../user-status.enum';

export class CurrentUserResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'email', example: 'user@example.com' })
  email!: string;

  @ApiProperty({ enum: [UserStatus.Active] })
  status!: UserStatus;

  static from(user: User): CurrentUserResponse {
    const response = new CurrentUserResponse();
    response.id = user.id;
    response.email = user.email;
    response.status = user.status;
    return response;
  }
}
