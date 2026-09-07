/**
 * Apple's "client secret", which is not a secret but a JWT (`AUTH-1`).
 *
 * Sign in with Apple has no static client secret. The token endpoint expects a
 * short-lived ES256 JWT that the relying party signs with a `.p8` key
 * downloaded once from the Apple Developer console, whose `iss` is the team id,
 * `sub` the client id (the Services ID), `aud` `https://appleid.apple.com`, and
 * whose lifetime Apple caps at six months.
 *
 * That is why `authEnv` carries three Apple values and a key path rather than
 * one string, and why this is a function rather than a config row: the value
 * expires, so it has to be minted, and a config row would go stale silently
 * halfway through a rollout.
 *
 * **The lifetime here is minutes, not months.** Apple's cap is an upper bound,
 * not a recommendation; a token that lives for one exchange cannot be replayed
 * from a log. Minting one per request costs a single ES256 signature.
 *
 * The key is read from disk on first use and cached as a `CryptoKey`, the same
 * arrangement `AccessTokenService` uses for the Ed25519 signing key — one read,
 * and a rotation is a volume remount plus a process restart.
 */

import { readFile } from 'node:fs/promises';

import { SignJWT, importPKCS8, type CryptoKey } from 'jose';

/** Apple's token endpoint audience. Fixed by Apple, not by a deployment. */
export const APPLE_AUDIENCE = 'https://appleid.apple.com';

/** How long a minted secret is valid. One exchange, with room for clock skew. */
export const APPLE_CLIENT_SECRET_TTL_SECONDS = 300;

export interface AppleSigningMaterial {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKeyPath: string;
  /** The Services ID registered at Apple; the `client_id` of the flow. */
  readonly clientId: string;
}

/**
 * Mint one client secret.
 *
 * `key` is passed in so the caller owns the caching; this function is pure
 * apart from the signature, which is what makes it testable with a key
 * generated in the test.
 */
export async function mintAppleClientSecret(
  material: Omit<AppleSigningMaterial, 'privateKeyPath'>,
  key: CryptoKey,
  now: number = Date.now(),
): Promise<string> {
  const issuedAt = Math.floor(now / 1_000);

  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: material.keyId })
    .setIssuer(material.teamId)
    .setSubject(material.clientId)
    .setAudience(APPLE_AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + APPLE_CLIENT_SECRET_TTL_SECONDS)
    .sign(key);
}

/** Read and import the `.p8`. Cached by the caller; see the header. */
export async function loadAppleSigningKey(path: string): Promise<CryptoKey> {
  return importPKCS8((await readFile(path)).toString('utf8'), 'ES256');
}
