/**
 * What the 3D scene should look like for a view state (P62 · TASK-062).
 *
 * Pure, so the scene's every state is a unit test without a WebGL context:
 * `rps-arena-3d.tsx` applies a pose to its meshes and nothing else. The same
 * rule as everywhere in this folder — nothing here decides an outcome. A lit
 * hand is lit because `lastCycleResult.outcome` says so, and a raised hand is
 * raised because the server named a winner.
 */

import type { RpsHandKind, RpsViewState } from '@jeiger/contracts';

import { arenaSkinOf, type ArenaSkin } from '@/lib/game/virtual-goods-stub';

export interface HandPose {
  /** The signal to shape the hand as, or a closed fist while nothing is known. */
  readonly kind: RpsHandKind | null;
  /** A commitment exists — the tile is drawn sealed. */
  readonly sealed: boolean;
  /** The pick is public (revealed, or the cycle resolved). */
  readonly shown: boolean;
  /** Lit as the winning hand, dimmed as the losing one. */
  readonly lit: 'win' | 'loss' | 'none';
}

export type SceneMood = 'waiting' | 'commit' | 'reveal' | 'result' | 'over';

export interface ScenePose {
  readonly me: HandPose;
  readonly opponent: HandPose;
  /** Fraction of the pick window left, or `null` when no clock is running. */
  readonly ring: number | null;
  /** The last tenth of the window — the ring turns the danger colour. */
  readonly urgent: boolean;
  readonly mood: SceneMood;
  readonly skin: ArenaSkin;
}

/** Below this fraction the ring is urgent — the same tenth `CountdownRing` uses. */
const URGENT_FRACTION = 0.1;

const IDLE: HandPose = { kind: null, sealed: false, shown: false, lit: 'none' };

export function poseFor(
  state: RpsViewState,
  cycleSeconds: number,
  now: number,
  localPick: RpsHandKind | null,
): ScenePose {
  const skin = arenaSkinOf(state.skins.arena);
  const ring = ringFraction(state.closesAt, cycleSeconds, now);
  const urgent = ring !== null && ring < URGENT_FRACTION;

  switch (state.phase) {
    case 'commit':
      return {
        me: {
          kind: localPick,
          sealed: state.myCommit !== 'none',
          shown: false,
          lit: 'none',
        },
        opponent: { ...IDLE, sealed: state.opponentCommitted },
        ring,
        urgent,
        mood: 'commit',
        skin,
      };
    case 'reveal':
      return {
        me: {
          kind: localPick,
          sealed: true,
          shown: state.myCommit === 'revealed' && localPick !== null,
          lit: 'none',
        },
        opponent: { kind: null, sealed: true, shown: false, lit: 'none' },
        ring: null,
        urgent: false,
        mood: 'reveal',
        skin,
      };
    case 'cycle_result':
    case 'match_result': {
      const result = state.lastCycleResult;
      const outcome =
        state.phase === 'match_result'
          ? (state.finalResult?.outcome ?? null)
          : (result?.outcome ?? null);
      return {
        me: {
          kind: result?.myPick ?? null,
          sealed: false,
          shown: result?.myPick != null,
          lit: outcome === 'win' ? 'win' : outcome === 'loss' ? 'loss' : 'none',
        },
        opponent: {
          kind: result?.opponentPick ?? null,
          sealed: false,
          shown: result?.opponentPick != null,
          lit: outcome === 'loss' ? 'win' : outcome === 'win' ? 'loss' : 'none',
        },
        ring: null,
        urgent: false,
        mood: state.phase === 'match_result' ? 'over' : 'result',
        skin,
      };
    }
    case 'waiting':
      return { me: IDLE, opponent: IDLE, ring: null, urgent: false, mood: 'waiting', skin };
    default:
      return { me: IDLE, opponent: IDLE, ring: null, urgent: false, mood: 'over', skin };
  }
}

function ringFraction(closesAt: string | null, cycleSeconds: number, now: number): number | null {
  if (closesAt === null || cycleSeconds <= 0) return null;
  const deadline = Date.parse(closesAt);
  if (Number.isNaN(deadline)) return null;
  const remaining = Math.max(0, (deadline - now) / 1000);
  return Math.min(1, remaining / cycleSeconds);
}
