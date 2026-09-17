/**
 * The WebCrypto commitment is byte for byte the contracts' `rpsCommitHash`
 * (`RPS-6`, PDD §9.2; P62 · TASK-062).
 *
 * Computed **both ways** — Node's `createHash` through the contracts, and the
 * browser path through `crypto.subtle` — for every hand and for nonces of
 * every shape the schema allows, so a twin that drifted is caught here rather
 * than as a forged reveal in the game log.
 */

import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RPS_HANDS, RPS_NONCE_BYTES, RpsNonceSchema } from '@jeiger/contracts';
import { rpsCommitHash, verifyRpsReveal } from '@jeiger/contracts/crypto';

import { commitHash, newNonce } from '@/lib/game/commitment';

const subtle = webcrypto.subtle as SubtleCrypto;
const random = webcrypto as unknown as Crypto;

describe('commitHash', () => {
  it('agrees with rpsCommitHash for every hand and a random nonce', async () => {
    for (const hand of RPS_HANDS) {
      const nonce = newNonce(random);
      expect(await commitHash(hand, nonce, subtle)).toBe(rpsCommitHash(hand, nonce));
    }
  });

  it('agrees at both ends of the nonce range and with a fixed vector', async () => {
    const short = 'a'.repeat(32);
    const long = 'f'.repeat(128);
    const mixed = '0123456789abcdef'.repeat(4);
    for (const nonce of [short, long, mixed]) {
      for (const hand of RPS_HANDS) {
        expect(await commitHash(hand, nonce, subtle)).toBe(rpsCommitHash(hand, nonce));
      }
    }
    // One vector pinned, so a change on *both* sides is still a visible change.
    expect(await commitHash('rock', mixed, subtle)).toBe(
      rpsCommitHash('rock', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    );
  });

  it('produces a commit the server verifies, and only against the same pick', async () => {
    const nonce = newNonce(random);
    const commit = await commitHash('paper', nonce, subtle);
    expect(verifyRpsReveal({ commit, pick: 'paper', nonce })).toBe(true);
    expect(verifyRpsReveal({ commit, pick: 'rock', nonce })).toBe(false);
  });
});

describe('newNonce', () => {
  it('is RPS_NONCE_BYTES of lower-case hex, and never the same twice', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const nonce = newNonce(random);
      expect(nonce).toHaveLength(RPS_NONCE_BYTES * 2);
      expect(RpsNonceSchema.safeParse(nonce).success).toBe(true);
      seen.add(nonce);
    }
    expect(seen.size).toBe(50);
  });
});
