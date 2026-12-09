export type TokenUse = 'access' | 'refresh';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export type TokenFailureCategory =
  | 'missing'
  | 'malformed'
  | 'signature'
  | 'expired'
  | 'claims'
  | 'token_use';

export type TokenVerification =
  | { ok: true; userId: string }
  | { ok: false; category: TokenFailureCategory };
