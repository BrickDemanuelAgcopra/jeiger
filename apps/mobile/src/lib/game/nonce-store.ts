/**
 * Where a sealed pick waits between commit and reveal (P63 · TASK-063).
 *
 * A commit is `sha256(pick || nonce)` and the reveal is the pick and the nonce
 * (PDD §9.2). The pair has to survive from the first call to the second — up
 * to thirty minutes (`rps.cycle_minutes`) — and P12b's design layer refused to
 * hold it: *"the nonce has to survive until the reveal, which means it belongs
 * to the client app's secure storage (`expo-secure-store` on mobile)"*. So:
 *
 * - **Memory first.** The pair lives in a module map for as long as the app
 *   does, which is the whole match in the normal case, and the read is
 *   synchronous so the arena can draw the held pick on the same render.
 * - **The keychain as the mirror.** An app killed inside the window — a phone
 *   call, the OS reclaiming memory — would otherwise leave a commit nobody can
 *   reveal, which the server resolves as no pick and forfeits (`RPS-3`). The
 *   write goes through `session/secure-store.ts`, the one keychain importer,
 *   and `restoreSealed` reads it back on the next open. The web keeps the same
 *   pair in `sessionStorage` (PRD §12 q352); a phone has no tab to scope to,
 *   so the entry is keyed by game and cycle and removed once revealed.
 * - **One entry per cycle.** A pick from cycle 2 can never be replayed as
 *   cycle 3's.
 */

import { RpsHandSchema, RpsNonceSchema, type RpsHandKind } from '@jeiger/contracts';
import { z } from 'zod';

import { forgetSealedPick, loadSealedPick, saveSealedPick } from '../session/secure-store';

export interface SealedPick {
  readonly pick: RpsHandKind;
  readonly nonce: string;
}

const SealedPickSchema = z.object({ pick: RpsHandSchema, nonce: RpsNonceSchema }).strict();

const memory = new Map<string, SealedPick>();

const keyOf = (gameId: string, cycleNo: number): string => `${gameId}:${String(cycleNo)}`;

/** Hold a pick in memory now and in the keychain as soon as it can be written. */
export async function rememberSealed(
  gameId: string,
  cycleNo: number,
  sealed: SealedPick,
): Promise<void> {
  memory.set(keyOf(gameId, cycleNo), sealed);
  await saveSealedPick(gameId, cycleNo, JSON.stringify(sealed));
}

/** The pick held in memory for this cycle, if any. Synchronous, for a render. */
export function recallSealed(gameId: string, cycleNo: number): SealedPick | undefined {
  return memory.get(keyOf(gameId, cycleNo));
}

/**
 * The pick for this cycle from memory, or from the keychain after a cold
 * start. A stored value that no longer parses is treated as none.
 */
export async function restoreSealed(
  gameId: string,
  cycleNo: number,
): Promise<SealedPick | undefined> {
  const held = recallSealed(gameId, cycleNo);
  if (held !== undefined) return held;

  const raw = await loadSealedPick(gameId, cycleNo);
  if (raw === null) return undefined;
  try {
    const parsed = SealedPickSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    memory.set(keyOf(gameId, cycleNo), parsed.data);
    return parsed.data;
  } catch {
    return undefined;
  }
}

/** Drop a pick once its reveal is accepted, or its commit was refused. */
export function forgetSealed(gameId: string, cycleNo: number): void {
  memory.delete(keyOf(gameId, cycleNo));
  void forgetSealedPick(gameId, cycleNo);
}

/** Test seam: drop every held pick. */
export function forgetAllSealed(): void {
  memory.clear();
}
