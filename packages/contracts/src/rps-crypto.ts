/**
 * The two halves of PDD §9.2's commit-reveal that need a hash — `RPS-6`.
 *
 * `@jeiger/contracts/crypto`, deliberately **not** part of the barrel. These
 * run on `node:crypto`, and the barrel is imported by browser bundles (the web
 * client, the design system): a barrel that pulled `node:crypto` in would hand
 * every page a polyfill for it, and the polyfill's own dependencies `eval`
 * (P62 · TASK-062, found by the CSP sweep). The API and the game server import
 * this entry; the browser computes the same digest with WebCrypto
 * (`apps/web/src/lib/game/commitment.ts`, tested against this both ways).
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import {
  RpsCommitHashSchema,
  RpsHandSchema,
  RpsNonceSchema,
  type RpsHandKind,
} from './rps-view-state.js';

/**
 * `sha256(pick || nonce)` — PDD §9.2, and the one definition of it.
 *
 * Concatenated with no separator because the PDD writes it that way, and it is
 * unambiguous here for a reason worth stating: `pick` comes from a three-member
 * closed set none of which is a prefix of another, and `nonce` is fixed-length
 * hex. There is exactly one way to split any input, so no two (pick, nonce)
 * pairs can produce the same preimage.
 */
export function rpsCommitHash(pick: RpsHandKind, nonce: string): string {
  return createHash('sha256').update(`${pick}${nonce}`, 'utf8').digest('hex');
}

/**
 * Does this reveal match the commit that was made?
 *
 * Constant-time, because the comparison is against a value the revealing player
 * chose and can vary at will. A byte-at-a-time comparison would leak how much
 * of a forged hash is right, and three picks times a known nonce is a small
 * enough space to walk with that.
 *
 * A malformed commit or nonce is `false` rather than a throw: a forged reveal
 * and a nonsensical one are the same refusal to the caller, and a throw here
 * would make the difference observable.
 */
export function verifyRpsReveal(input: {
  readonly commit: string;
  readonly pick: RpsHandKind;
  readonly nonce: string;
}): boolean {
  if (!RpsCommitHashSchema.safeParse(input.commit).success) return false;
  if (!RpsNonceSchema.safeParse(input.nonce).success) return false;
  if (!RpsHandSchema.safeParse(input.pick).success) return false;

  const expected = Buffer.from(rpsCommitHash(input.pick, input.nonce), 'hex');
  const actual = Buffer.from(input.commit, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
