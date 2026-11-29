import { User } from '@/modules/users/user.entity';

import { RegistrationMethod } from './registration-method.enum';

export type RegisterResult =
  | { kind: 'created'; user: User }
  | {
      kind: 'verification';
      confirmationRequired: true;
      method: RegistrationMethod;
      attemptId: string;
      expiresInSeconds: number;
      resendAfterSeconds: number;
    };
