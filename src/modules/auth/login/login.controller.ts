import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { OriginCsrfGuard } from '@/core/http/origin-csrf.guard';

import { AuthThrottlerGuard } from '../http/auth-throttler.guard';
import { AuthCookies } from '../tokens/auth-cookies';
import { ConfirmLoginDto } from './dto/confirm-login.dto';
import { ConfirmationRequiredResponse } from './dto/confirmation-required.response';
import { LoginDto } from './dto/login.dto';
import { ResendAcceptedResponse } from './dto/resend-accepted.response';
import { ResendLoginDto } from './dto/resend-login.dto';
import { LoginService } from './login.service';

// The CSRF check runs first, before throttling and validation (research R-6)
@ApiTags('auth')
@Controller('auth/login')
@UseGuards(OriginCsrfGuard, AuthThrottlerGuard)
@SkipThrottle({ registration: true, refresh: true })
@ApiForbiddenResponse({
  description:
    'Cross-origin request from an untrusted origin or without X-CSRF-Protection',
})
export class LoginController {
  constructor(
    private readonly loginService: LoginService,
    private readonly authCookies: AuthCookies,
  ) {}

  // The global pipe does not transform, so the normalized email needs a handler-level pipe
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @SkipThrottle({ default: true, registration: true, refresh: true })
  @UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
  @ApiOperation({
    operationId: 'login',
    summary: 'Sign in with email and password',
  })
  @ApiNoContentResponse({
    description: 'Signed in (email confirmation disabled); both cookies set',
  })
  @ApiAcceptedResponse({
    type: ConfirmationRequiredResponse,
    description: 'Email confirmation required; no cookie set',
  })
  @ApiBadRequestResponse({ description: 'Invalid request body' })
  @ApiUnauthorizedResponse({
    description:
      'Identical for unknown email, wrong password, and any non-active status',
  })
  @ApiTooManyRequestsResponse({
    description:
      'Rate limit, five failed sign-ins in 15 minutes, or the previous email less than 60 s ago',
  })
  @ApiServiceUnavailableResponse({
    description:
      'Database or signing unavailable, or the attempt was saved but the email could not be sent',
  })
  async login(
    @Body() dto: LoginDto,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ConfirmationRequiredResponse | undefined> {
    const result = await this.loginService.login(dto, request.ip, request.id);
    if (result.kind === 'confirmation_required') {
      reply.status(HttpStatus.ACCEPTED);
      return ConfirmationRequiredResponse.from(result);
    }
    this.authCookies.set(reply, result.pair);
    return undefined;
  }

  @Post('confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  @SkipThrottle({ login: true, registration: true, refresh: true })
  @UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
  @ApiOperation({
    operationId: 'confirmLogin',
    summary: 'Confirm a sign-in with the emailed code or link token',
  })
  @ApiNoContentResponse({ description: 'Signed in; both cookies set' })
  @ApiBadRequestResponse({
    description:
      'Malformed body; or unknown, expired, used, replaced, or user-inactive attempt; or a wrong code',
  })
  @ApiUnauthorizedResponse({
    description: 'The user is no longer active',
  })
  @ApiTooManyRequestsResponse({
    description:
      'Rate limit, or the attempt was exhausted by five wrong codes (sign in again)',
  })
  @ApiServiceUnavailableResponse({
    description: 'Database or token signing unavailable; no cookie is set',
  })
  async confirm(
    @Body() dto: ConfirmLoginDto,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    const pair = await this.loginService.confirm(dto, request.id);
    this.authCookies.set(reply, pair);
  }

  @Post('resend')
  @HttpCode(HttpStatus.ACCEPTED)
  @SkipThrottle({ login: true, registration: true, refresh: true })
  @UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
  @ApiOperation({
    operationId: 'resendLoginConfirmation',
    summary: 'Send a new code or link for an open sign-in attempt',
  })
  @ApiAcceptedResponse({
    type: ResendAcceptedResponse,
    description: 'New secret emailed; the previous one no longer works',
  })
  @ApiBadRequestResponse({
    description:
      'Malformed body; unknown, confirmed, replaced, or user-inactive attempt',
  })
  @ApiTooManyRequestsResponse({
    description:
      'Rate limit, previous email less than 60 s ago (with retryAfterSeconds), or an exhausted attempt (without)',
  })
  @ApiServiceUnavailableResponse({
    description:
      'Email could not be sent; the new secret is kept, next send after 60 s',
  })
  async resend(
    @Body() dto: ResendLoginDto,
    @Req() request: FastifyRequest,
  ): Promise<ResendAcceptedResponse> {
    return ResendAcceptedResponse.from(
      await this.loginService.resend(dto, request.id),
    );
  }
}
