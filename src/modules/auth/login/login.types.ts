import { TokenPair } from '../tokens/tokens.types';
import { LoginMethod } from './login-method.enum';

export type LoginResult =
  | { kind: 'signed_in'; pair: TokenPair }
  | {
      kind: 'confirmation_required';
      confirmationRequired: true;
      method: LoginMethod;
      attemptId: string;
      expiresInSeconds: number;
      resendAfterSeconds: number;
    };

export interface ResendAccepted {
  method: LoginMethod;
  attemptId: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}
