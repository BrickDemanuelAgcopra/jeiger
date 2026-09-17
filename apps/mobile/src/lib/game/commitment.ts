/**
 * The phone's half of PDD §9.2's commit-reveal (`RPS-6`; P63 · TASK-063).
 *
 * `@jeiger/contracts` defines `sha256(pick || nonce)` once, in `rpsCommitHash`
 * over `node:crypto` — which Hermes cannot run, and which the contracts keep
 * out of their barrel for exactly that reason (`@jeiger/contracts/crypto`).
 * `apps/web` has a WebCrypto twin; this is the `expo-crypto` twin, and
 * `test/commitment.test.ts` computes every vector **both ways** (P56's rule
 * for a builtin that exists on two runtimes): the preimage is the UTF-8 of the
 * hand word followed by the lower-case hex nonce, no separator, and the digest
 * is lower-case hex. A twin that drifted would produce a commit the server
 * refuses at reveal, which the game log records as a forged reveal.
 *
 * ## Why `expo-crypto` and not a JavaScript SHA-256
 *
 * Hermes has no `crypto.subtle`, and a pure-JS digest is a second
 * implementation of a primitive the platform already ships natively.
 * `digestStringAsync` is the OS's SHA-256; `getRandomBytes` is its CSPRNG.
 * Both are injectable so the test can drive the preimage rule through Node's
 * `createHash` without a native module.
 *
 * The nonce is `RPS_NONCE_BYTES` (32) random bytes as 64 hex characters — the
 * same size the API's own tests use. There are only three picks, so the nonce
 * is what makes the commitment a secret rather than three guesses.
 */

import * as Crypto from 'expo-crypto';
import { RPS_NONCE_BYTES, RpsCommitHashSchema, type RpsHandKind } from '@jeiger/contracts';

/** SHA-256 of a UTF-8 string, as hex. The default is the OS's digest. */
export type Sha256Hex = (text: string) => Promise<string>;
/** `count` random bytes from a CSPRNG. The default is the OS's. */
export type RandomBytes = (count: number) => Uint8Array;

const HEX = '0123456789abcdef';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += HEX[byte >> 4]! + HEX[byte & 0x0f]!;
  return out;
}

const osDigest: Sha256Hex = (text) =>
  Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text, {
    encoding: Crypto.CryptoEncoding.HEX,
  });

/** The bytes the hash is taken over: the hand word then the nonce, nothing between. */
export function commitPreimage(pick: RpsHandKind, nonce: string): string {
  return `${pick}${nonce}`;
}

/** A fresh nonce, from the platform's CSPRNG. */
export function newNonce(random: RandomBytes = Crypto.getRandomBytes): string {
  return toHex(random(RPS_NONCE_BYTES));
}

/** `sha256(pick || nonce)`, lower-case hex — byte for byte `rpsCommitHash`. */
export async function commitHash(
  pick: RpsHandKind,
  nonce: string,
  digest: Sha256Hex = osDigest,
): Promise<string> {
  const hex = await digest(commitPreimage(pick, nonce));
  return RpsCommitHashSchema.parse(hex.toLowerCase());
}
