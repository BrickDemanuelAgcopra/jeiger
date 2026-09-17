/**
 * The browser half of PDD §9.2's commit-reveal (`RPS-6`; P62 · TASK-062).
 *
 * `@jeiger/contracts` defines `sha256(pick || nonce)` once, in `rpsCommitHash`,
 * over `node:crypto` — which a browser bundle cannot run. This is its WebCrypto
 * twin, and `test/unit/commitment.test.ts` computes every vector **both ways**
 * (P56's rule for a builtin that exists on two runtimes): the preimage is the
 * UTF-8 of the hand word followed by the lower-case hex nonce, no separator,
 * and the digest is lower-case hex. A twin that drifted would produce a commit
 * the server refuses at reveal, which the log records as a forged reveal.
 *
 * The nonce is `RPS_NONCE_BYTES` (32) random bytes as 64 hex characters — the
 * same size the API's own tests use. There are only three picks, so the nonce
 * is what makes the commitment a secret rather than three guesses.
 */

import { RPS_NONCE_BYTES, RpsCommitHashSchema, type RpsHandKind } from '@jeiger/contracts';

const HEX = '0123456789abcdef';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += HEX[byte >> 4]! + HEX[byte & 0x0f]!;
  return out;
}

/** A fresh nonce, from the platform's CSPRNG. */
export function newNonce(random: Crypto = globalThis.crypto): string {
  return toHex(random.getRandomValues(new Uint8Array(RPS_NONCE_BYTES)));
}

/** `sha256(pick || nonce)`, lower-case hex — byte for byte `rpsCommitHash`. */
export async function commitHash(
  pick: RpsHandKind,
  nonce: string,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<string> {
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`${pick}${nonce}`));
  return RpsCommitHashSchema.parse(toHex(new Uint8Array(digest)));
}
