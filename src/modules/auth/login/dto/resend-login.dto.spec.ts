import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ResendLoginDto } from './resend-login.dto';

const ATTEMPT_ID = '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f';

const failedProperties = async (
  body: Record<string, unknown>,
): Promise<string[]> =>
  (await validate(plainToInstance(ResendLoginDto, body))).map(
    (error) => error.property,
  );

describe('ResendLoginDto', () => {
  it('should accept a uuid attemptId', async () => {
    await expect(failedProperties({ attemptId: ATTEMPT_ID })).resolves.toEqual(
      [],
    );
  });

  it.each([
    ['missing', {}],
    ['not a uuid', { attemptId: 'not-a-uuid' }],
    ['a number', { attemptId: 42 }],
  ])('should reject an attemptId that is %s', async (_case, body) => {
    await expect(failedProperties(body)).resolves.toEqual(['attemptId']);
  });

  it('should strip extra fields', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });

    const dto = (await pipe.transform(
      { attemptId: ATTEMPT_ID, email: 'user@example.com' },
      { type: 'body', metatype: ResendLoginDto },
    )) as Record<string, unknown>;

    expect(dto).toEqual({ attemptId: ATTEMPT_ID });
  });
});
