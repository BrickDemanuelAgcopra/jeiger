/**
 * The `expo-crypto` commitment is byte for byte the contracts' `rpsCommitHash`
 * (`RPS-6`, PDD §9.2; P63 · TASK-063).
 *
 * Computed **both ways** — Node's `createHash` through the contracts, and the
 * phone path through `commitHash` — for every hand and for nonces of every
 * shape the schema allows, so a twin that drifted is caught here rather than
 * as a forged reveal in the game log. The OS digest itself cannot run under
 * Jest, so the phone path is driven two ways too: with Node's digest injected
 * (proving the preimage rule), and with `expo-crypto` mocked (proving the
 * default asks the OS for SHA-256 as hex).
 */

/* oxlint-disable no-await-in-loop -- each vector is hashed and compared in order on
   purpose: a failure names the hand and nonce it happened on. */

import { createHash } from 'node:crypto';
import { RPS_HANDS, RPS_NONCE_BYTES, RpsNonceSchema } from '@jeiger/contracts';
import { rpsCommitHash, verifyRpsReveal } from '@jeiger/contracts/crypto';

import { commitHash, commitPreimage, newNonce } from '@/lib/game/commitment';

const mockDigestCalls: { algorithm: string; data: string; encoding: string | undefined }[] = [];

jest.mock('expo-crypto', () => {
  // Required inside the factory: Jest hoists `jest.mock` above the imports.
  const nodeCrypto = require('node:crypto') as typeof import('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex' },
    digestStringAsync: async (
      algorithm: string,
      data: string,
      options?: { encoding?: string },
    ): Promise<string> => {
      mockDigestCalls.push({ algorithm, data, encoding: options?.encoding });
      // Upper-case on purpose: the phone path must not depend on the OS's case.
      return nodeCrypto.createHash('sha256').update(data, 'utf8').digest('hex').toUpperCase();
    },
    getRandomBytes: (count: number): Uint8Array => new Uint8Array(nodeCrypto.randomBytes(count)),
  };
});

const nodeDigest = async (text: string): Promise<string> =>
  createHash('sha256').update(text, 'utf8').digest('hex');

describe('commitHash', () => {
  beforeEach(() => {
    mockDigestCalls.length = 0;
  });

  it('agrees with rpsCommitHash for every hand and a random nonce, with Node’s digest injected', async () => {
    for (const hand of RPS_HANDS) {
      const nonce = newNonce();
      expect(await commitHash(hand, nonce, nodeDigest)).toBe(rpsCommitHash(hand, nonce));
    }
  });

  it('agrees at both ends of the nonce range and with a fixed vector', async () => {
    const short = 'a'.repeat(32);
    const long = 'f'.repeat(128);
    const mixed = '0123456789abcdef'.repeat(4);
    for (const nonce of [short, long, mixed]) {
      for (const hand of RPS_HANDS) {
        expect(await commitHash(hand, nonce, nodeDigest)).toBe(rpsCommitHash(hand, nonce));
      }
    }
    // One vector pinned, so a change on *both* sides is still a visible change.
    expect(await commitHash('rock', mixed, nodeDigest)).toBe(
      rpsCommitHash('rock', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    );
  });

  it('asks the OS for SHA-256 as hex over the same preimage, and lower-cases the answer', async () => {
    const nonce = 'b'.repeat(64);
    const hash = await commitHash('paper', nonce);
    expect(mockDigestCalls).toStrictEqual([
      { algorithm: 'SHA-256', data: commitPreimage('paper', nonce), encoding: 'hex' },
    ]);
    expect(hash).toBe(rpsCommitHash('paper', nonce));
    expect(hash).toBe(hash.toLowerCase());
  });

  it('produces a commit the server verifies, and only against the same pick', async () => {
    const nonce = newNonce();
    const commit = await commitHash('paper', nonce, nodeDigest);
    expect(verifyRpsReveal({ commit, pick: 'paper', nonce })).toBe(true);
    expect(verifyRpsReveal({ commit, pick: 'rock', nonce })).toBe(false);
  });
});

describe('newNonce', () => {
  it('is RPS_NONCE_BYTES of lower-case hex, and never the same twice', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const nonce = newNonce();
      expect(nonce).toHaveLength(RPS_NONCE_BYTES * 2);
      expect(nonce).toBe(nonce.toLowerCase());
      expect(RpsNonceSchema.safeParse(nonce).success).toBe(true);
      seen.add(nonce);
    }
    expect(seen.size).toBe(50);
  });

  it('draws from the injected source, so the OS CSPRNG is the default and not the only path', () => {
    const nonce = newNonce(() => new Uint8Array(RPS_NONCE_BYTES).fill(0xab));
    expect(nonce).toBe('ab'.repeat(RPS_NONCE_BYTES));
  });
});
