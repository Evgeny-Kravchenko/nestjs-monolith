import {
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

export type Dependency = 'database' | 'signing';

// A failing dependency is a 503, never a 401: the client must not think its credentials were wrong
export async function callDependency<T>(
  logger: Logger,
  dependency: Dependency,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof HttpException) {
      throw error;
    }
    logger.error({ event: 'dependency.unavailable', dependency });
    throw new ServiceUnavailableException('Service temporarily unavailable');
  }
}
