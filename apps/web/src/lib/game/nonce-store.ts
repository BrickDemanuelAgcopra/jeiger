/**
 * Where a sealed pick waits between commit and reveal (P62 · TASK-062).
 *
 * A commit is `sha256(pick || nonce)` and the reveal is the pick and the nonce
 * (PDD §9.2). The pair has to survive from the first call to the second — up
 * to thirty minutes (`rps.cycle_minutes`) — and P12b's design layer refused to
 * hold it: "the nonce has to survive until the reveal, so it belongs to the
 * app — never to `localStorage`". So:
 *
 * - **Memory first.** The pair lives in a module map for as long as the page
 *   does, which is the whole match in the normal case.
 * - **`sessionStorage` as the mirror.** A reload inside the window would
 *   otherwise leave a commit nobody can reveal, which the server resolves as
 *   no pick and forfeits (`RPS-3`). `sessionStorage` is scoped to this tab and
 *   cleared when it closes; it is not `localStorage` and it holds no token.
 *   Recorded as PRD §12 q352.
 * - **One entry per cycle**, keyed by game and cycle, removed once the reveal
 *   is accepted. A pick from cycle 2 can never be replayed as cycle 3's.
 *
 * Every storage access is wrapped: a private window or blocked site data
 * throws, and the memory copy still carries the normal case.
 */

import { RpsHandSchema, RpsNonceSchema, type RpsHandKind } from '@jeiger/contracts';
import { z } from 'zod';

export interface SealedPick {
  readonly pick: RpsHandKind;
  readonly nonce: string;
}

const SealedPickSchema = z.object({ pick: RpsHandSchema, nonce: RpsNonceSchema }).strict();

const memory = new Map<string, SealedPick>();

const keyOf = (gameId: string, cycleNo: number): string => `jeiger:rps:${gameId}:${cycleNo}`;

function storage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

export function rememberSealed(gameId: string, cycleNo: number, sealed: SealedPick): void {
  const key = keyOf(gameId, cycleNo);
  memory.set(key, sealed);
  try {
    storage()?.setItem(key, JSON.stringify(sealed));
  } catch {
    // The memory copy carries the normal case.
  }
}

export function recallSealed(gameId: string, cycleNo: number): SealedPick | undefined {
  const key = keyOf(gameId, cycleNo);
  const held = memory.get(key);
  if (held !== undefined) return held;
  try {
    const raw = storage()?.getItem(key);
    if (raw === null || raw === undefined) return undefined;
    const parsed = SealedPickSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    memory.set(key, parsed.data);
    return parsed.data;
  } catch {
    return undefined;
  }
}

export function forgetSealed(gameId: string, cycleNo: number): void {
  const key = keyOf(gameId, cycleNo);
  memory.delete(key);
  try {
    storage()?.removeItem(key);
  } catch {
    // Nothing to do; the entry is gone from memory.
  }
}

/** Test seam: drop every held pick. */
export function forgetAllSealed(): void {
  memory.clear();
}
