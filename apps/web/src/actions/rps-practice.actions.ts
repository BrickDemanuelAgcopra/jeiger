'use server';

/**
 * One practice round against the house (`/games/practice`, PRD §12 q1345).
 *
 * The house's hand is drawn here, on the server, and the round is resolved
 * by the contracts' own `resolveCycle` — the rule the game server applies —
 * so the practice page, like the real arena, never computes a result in the
 * browser (`rps-purity.test.ts`). Nothing is stored, charged or ranked: a
 * practice round decides nothing but what the face-off shows.
 */

import { randomInt } from 'node:crypto';
import {
  RPS_HANDS,
  RpsHandSchema,
  resolveCycle,
  type RpsCycleOutcome,
  type RpsHandKind,
} from '@jeiger/contracts';

import { hasSessionCookie } from '@/lib/server/session';

export interface PracticeRound {
  readonly opponentPick: RpsHandKind;
  readonly outcome: RpsCycleOutcome;
}

/** `null` when the pick is not a hand or nobody is signed in. */
export async function playPracticeRound(pick: unknown): Promise<PracticeRound | null> {
  const mine = RpsHandSchema.safeParse(pick);
  if (!mine.success || !(await hasSessionCookie())) return null;
  const house = RPS_HANDS[randomInt(RPS_HANDS.length)] ?? 'rock';
  const resolution = resolveCycle({
    challenger: mine.data,
    challengee: house,
    policy: 'replay',
    doubleNoPicksSoFar: 0,
  });
  const winner = resolution.kind === 'played' ? resolution.winner : null;
  return {
    opponentPick: house,
    outcome: winner === 'challenger' ? 'win' : winner === 'challengee' ? 'loss' : 'draw',
  };
}
