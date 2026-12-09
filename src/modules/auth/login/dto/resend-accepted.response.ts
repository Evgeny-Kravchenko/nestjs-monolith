import { ApiProperty } from '@nestjs/swagger';

import { LoginMethod } from '../login-method.enum';
import type { ResendAccepted } from '../login.types';

export class ResendAcceptedResponse {
  @ApiProperty({ enum: LoginMethod })
  method!: LoginMethod;

  @ApiProperty({ format: 'uuid' })
  attemptId!: string;

  @ApiProperty({ type: 'integer', enum: [600] })
  expiresInSeconds!: number;

  @ApiProperty({ type: 'integer', enum: [60] })
  resendAfterSeconds!: number;

  static from(result: ResendAccepted): ResendAcceptedResponse {
    const response = new ResendAcceptedResponse();
    response.method = result.method;
    response.attemptId = result.attemptId;
    response.expiresInSeconds = result.expiresInSeconds;
    response.resendAfterSeconds = result.resendAfterSeconds;
    return response;
  }
}
