import { ApiProperty } from '@nestjs/swagger';

import { LoginMethod } from '../login-method.enum';
import type { LoginResult } from '../login.types';

export class ConfirmationRequiredResponse {
  @ApiProperty({ enum: [true] })
  confirmationRequired!: true;

  @ApiProperty({ enum: LoginMethod })
  method!: LoginMethod;

  @ApiProperty({ format: 'uuid' })
  attemptId!: string;

  @ApiProperty({ type: 'integer', enum: [600] })
  expiresInSeconds!: number;

  @ApiProperty({ type: 'integer', enum: [60] })
  resendAfterSeconds!: number;

  static from(
    result: Extract<LoginResult, { kind: 'confirmation_required' }>,
  ): ConfirmationRequiredResponse {
    const response = new ConfirmationRequiredResponse();
    response.confirmationRequired = result.confirmationRequired;
    response.method = result.method;
    response.attemptId = result.attemptId;
    response.expiresInSeconds = result.expiresInSeconds;
    response.resendAfterSeconds = result.resendAfterSeconds;
    return response;
  }
}
