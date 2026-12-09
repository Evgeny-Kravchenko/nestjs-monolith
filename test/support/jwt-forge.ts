import { createHmac } from 'node:crypto';

export type ForgedAlgorithm = 'HS256' | 'HS512' | 'none';

export interface ForgeJwtOptions {
  header: { alg: ForgedAlgorithm } & Record<string, unknown>;
  payload: Record<string, unknown>;
  key?: string;
}

const HMAC_DIGEST: Record<Exclude<ForgedAlgorithm, 'none'>, string> = {
  HS256: 'sha256',
  HS512: 'sha512',
};

const encode = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

// Builds tokens the app must reject (wrong alg, foreign key, odd claims) without a JWT library
export function forgeJwt({ header, payload, key }: ForgeJwtOptions): string {
  const signingInput = `${encode({ typ: 'JWT', ...header })}.${encode(payload)}`;

  if (header.alg === 'none') {
    return `${signingInput}.`;
  }
  if (key === undefined) {
    throw new Error(`forgeJwt: ${header.alg} needs a key`);
  }

  const signature = createHmac(HMAC_DIGEST[header.alg], key)
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${signature}`;
}
