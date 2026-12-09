import {
  ArgumentsHost,
  HttpServer,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

import { codedHttpException } from './coded-http.exception';
import { RetryAfterFilter } from './retry-after.filter';
import { TooManyRequestsException } from './too-many-requests.exception';

describe('RetryAfterFilter', () => {
  let reply: { header: jest.Mock };
  let host: ArgumentsHost;
  let adapter: jest.Mocked<Pick<HttpServer, 'reply' | 'isHeadersSent' | 'end'>>;
  let filter: RetryAfterFilter;

  beforeEach(() => {
    reply = { header: jest.fn() };
    host = {
      getArgByIndex: (index: number) => (index === 1 ? reply : undefined),
    } as unknown as ArgumentsHost;
    adapter = {
      reply: jest.fn(),
      isHeadersSent: jest.fn().mockReturnValue(false),
      end: jest.fn(),
    };
    filter = new RetryAfterFilter(adapter as unknown as HttpServer);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should set Retry-After from retryAfterSeconds and keep status and body', () => {
    const exception = new TooManyRequestsException('Too many attempts', 13);

    filter.catch(exception, host);

    expect(reply.header).toHaveBeenCalledWith('Retry-After', '13');
    expect(adapter.reply).toHaveBeenCalledWith(
      reply,
      exception.getResponse(),
      429,
    );
  });

  it('should set Retry-After on a non-429 body carrying retryAfterSeconds', () => {
    const exception = codedHttpException(503, 'mail_unavailable', 'Later', {
      retryAfterSeconds: 60,
    });

    filter.catch(exception, host);

    expect(reply.header).toHaveBeenCalledWith('Retry-After', '60');
    expect(adapter.reply).toHaveBeenCalledWith(
      reply,
      exception.getResponse(),
      503,
    );
  });

  it('should not set Retry-After when the body has no retryAfterSeconds', () => {
    const exception = new TooManyRequestsException('Too many attempts');

    filter.catch(exception, host);

    expect(reply.header).not.toHaveBeenCalled();
    expect(adapter.reply).toHaveBeenCalledWith(
      reply,
      exception.getResponse(),
      429,
    );
  });

  it('should not set Retry-After when retryAfterSeconds is not a number', () => {
    const exception = codedHttpException(401, 'invalid_credentials', 'No', {
      retryAfterSeconds: '60',
    });

    filter.catch(exception, host);

    expect(reply.header).not.toHaveBeenCalled();
  });

  it('should reply like the default filter for a plain HttpException', () => {
    const exception = new UnauthorizedException();

    filter.catch(exception, host);

    expect(reply.header).not.toHaveBeenCalled();
    expect(adapter.reply).toHaveBeenCalledWith(
      reply,
      exception.getResponse(),
      401,
    );
  });

  it('should delegate non-HTTP errors to the base filter', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const baseCatch = jest.spyOn(BaseExceptionFilter.prototype, 'catch');
    const error = new Error('boom');

    filter.catch(error, host);

    expect(baseCatch).toHaveBeenCalledWith(error, host);
    expect(reply.header).not.toHaveBeenCalled();
    expect(adapter.reply).toHaveBeenCalledWith(
      reply,
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
  });
});
