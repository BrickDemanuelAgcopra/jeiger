/**
 * The room's absolute state, projected for one viewer — and the scene's pose
 * for that view (`RPS-2`, `RPS-3`, `RPS-5`, `RPS-6`; PDD §9.2, §9.3;
 * P62 · TASK-062 on the web, moved here by P63 · TASK-063 for the phone).
 *
 * ## Why this is in `@jeiger/contracts`
 *
 * The room syncs one seat-named state to both players (`rps-room.ts`); the
 * design layer draws a viewer-relative `RpsViewState` (`rps-view-state.ts`).
 * The projection between them decides *which phase a screen shows* and *whose
 * seal is drawn* — and two clients that projected differently would show two
 * players two different games. P56's rule for the phone: a pure rule the web
 * and the app both apply lives here once, and each keeps a thin re-export.
 *
 * ## It decides nothing
 *
 * Every outcome here is read, never computed. A cycle's winner is the room's
 * `winner` projected through `cycleResultFor`, which never compares two picks;
 * a match's outcome is the room's `winner` against the viewer's seat; and the
 * 0 % / 100 % of `RPS-5` are `RPS_WINNER_PERCENT` / `RPS_LOSER_PERCENT`, the
 * constants the binding writes. No beats-table, and the clients' purity tests
 * grep for one.
 *
 * ## Two sources, one shape
 *
 * Before the socket is up, and while it is down, a page still has P58's
 * `GET /games/:gameId` — enough to draw the window, the score and the viewer's
 * own progress, so a player can still commit through the API while the room
 * is being rebuilt (ADR-067: the room moves nothing). Once a snapshot arrives
 * it takes over, because it also knows the opponent's progress and connection.
 *
 * ## What is announced is not what is stored
 *
 * A resolved cycle stays in `cycles`; the sheet announces one only while the
 * `cycle_resolved` message that carried it is being shown (`announced`). A
 * room rebuilt after a restart announces nothing (ADR-067 §2), and neither
 * does this: history is drawn from the record, the sheet from the message.
 */

import { cycleResultFor, otherSeat, RPS_LOSER_PERCENT, RPS_WINNER_PERCENT } from './rps.js';
import type { RpsCycleResolution, RpsSeat } from './rps.js';
import type {
  RpsRoomCycleSnapshot,
  RpsRoomMatchDecided,
  RpsRoomResolvedCycle,
  RpsRoomStateSnapshot,
} from './rps-room.js';
import { RpsVictoryAnimationSchema } from './rps-view-state.js';
import type {
  RpsBadgeLook,
  RpsCycleResult,
  RpsHandKind,
  RpsPhase,
  RpsPlayer,
  RpsRenderMode,
  RpsViewState,
} from './rps-view-state.js';
import type { GameView } from './rps-wire.js';

/*
 * ---------------------------------------------------------------------------
 * The projection
 * ---------------------------------------------------------------------------
 */

/**
 * The arena skin every seat carries until PDD §9.4's inventory exists — the
 * same constant `apps/game`'s room state defaults to (PRD §12 q337).
 */
export const DEFAULT_ARENA_SKIN_ID = 'default';

/** What the page knows about the two people and the event; presentation only. */
export interface ArenaPresentation {
  readonly seat: RpsSeat;
  readonly me: RpsPlayer;
  readonly opponent: RpsPlayer;
  readonly eventTitle: string;
  readonly stake?: RpsViewState['stake'];
}

export interface ProjectionInput {
  readonly game: GameView;
  readonly snapshot: RpsRoomStateSnapshot | null;
  readonly presentation: ArenaPresentation;
  /** The scene actually drawn, after the device and reduced-motion fallbacks. */
  readonly renderMode: RpsRenderMode;
  /** The cycle the sheet is announcing right now, from `cycle_resolved`. */
  readonly announced: RpsRoomResolvedCycle | null;
  /** A `match_decided` message the snapshot has not caught up with yet. */
  readonly decided: RpsRoomMatchDecided | null;
  /** The viewer's own sealed pick for the open cycle, if this device holds one. */
  readonly localPick: RpsHandKind | null;
  /**
   * Resolve the skin id the room reports to one this build can draw.
   *
   * The catalogue is the client's (P102 replaces a stub with a read), so the
   * projection asks rather than knows. Absent, the reported id passes through
   * and an empty one is the default.
   */
  readonly arenaSkinOf?: (reported: string | null) => string;
  /**
   * P102c: resolve a seat's `skin` SKU to one this build can draw, or `null`
   * for the arena's own glow. Absent, no seat's glow is projected.
   */
  readonly glowOf?: (reported: string | null) => string | null;
  /**
   * P102c: a seat's `badge` SKU as a screen draws it, or `undefined` for one
   * the catalogue does not know. Absent, no badge is projected.
   */
  readonly badgeOf?: (reported: string | null) => RpsBadgeLook | undefined;
}

/** A player with the badge the room reports for their seat, when the catalogue knows it. */
function withBadge(
  player: RpsPlayer,
  reported: string | null | undefined,
  badgeOf: ProjectionInput['badgeOf'],
): RpsPlayer {
  const badge = badgeOf === undefined ? undefined : badgeOf(reported ?? null);
  return badge === undefined ? player : { ...player, badge };
}

/** The row's three columns back into the contracts' discriminated shape. */
export function toResolution(
  cycle: Pick<RpsRoomCycleSnapshot, 'kind' | 'winner' | 'reason'>,
): RpsCycleResolution {
  switch (cycle.kind) {
    case 'played':
      return { kind: 'played', winner: cycle.winner, reason: 'played' };
    case 'forfeit':
      return { kind: 'forfeit', winner: cycle.winner ?? 'challenger', reason: 'forfeit' };
    case 'match_forfeit':
      return {
        kind: 'match_forfeit',
        winner: cycle.winner ?? 'challenger',
        reason: 'double_no_pick',
      };
    case 'cancel':
      return { kind: 'cancel', reason: 'double_no_pick' };
    default:
      return { kind: 'replay', reason: cycle.reason ?? 'double_no_pick' };
  }
}

function resultFor(
  seat: RpsSeat,
  cycle: Pick<
    RpsRoomCycleSnapshot,
    'cycleNo' | 'challengerPick' | 'challengeePick' | 'kind' | 'winner' | 'reason'
  > &
    Partial<Pick<RpsRoomCycleSnapshot, 'banter'>>,
): RpsCycleResult {
  return {
    ...cycleResultFor(seat, {
      cycleNo: cycle.cycleNo,
      challengerPick: cycle.challengerPick,
      challengeePick: cycle.challengeePick,
      resolution: toResolution(cycle),
    }),
    // P84c's line rides alongside rather than through `cycleResultFor`: that
    // function is the *outcome* projector `apps/api`, `apps/game` and both
    // clients run, and a decoration has no business in it.
    ...(cycle.banter == null ? {} : { banter: cycle.banter }),
  };
}

function finalResultFor(
  seat: RpsSeat,
  winner: RpsSeat | null,
): RpsViewState['finalResult'] | undefined {
  if (winner === null) return undefined;
  const won = winner === seat;
  return {
    outcome: won ? 'win' : 'loss',
    myPercent: won ? RPS_WINNER_PERCENT : RPS_LOSER_PERCENT,
    opponentPercent: won ? RPS_LOSER_PERCENT : RPS_WINNER_PERCENT,
  };
}

const passThroughSkin = (reported: string | null): string =>
  reported === null || reported.length === 0 ? DEFAULT_ARENA_SKIN_ID : reported;

export function toViewState(input: ProjectionInput): RpsViewState {
  const { game, snapshot, presentation, announced, decided } = input;
  const { seat } = presentation;
  const opponentSeat = otherSeat(seat);
  const skinOf = input.arenaSkinOf ?? passThroughSkin;

  const live = snapshot !== null && snapshot.gameState !== null;
  const state = decided !== null ? 'Finished' : live ? snapshot.gameState! : game.state;
  const bestOf = live && snapshot.bestOf > 0 ? snapshot.bestOf : game.bestOf;

  const mine = live ? snapshot[seat] : null;
  const theirs = live ? snapshot[opponentSeat] : null;
  const myCommitted = mine?.committed ?? game.currentCycle?.committed ?? false;
  const myRevealed = mine?.revealed ?? game.currentCycle?.revealed ?? false;

  const cycles: readonly RpsCycleResult[] = live
    ? snapshot.cycles.map((cycle) => resultFor(seat, cycle))
    : [];

  const scores = live
    ? {
        me: seat === 'challenger' ? snapshot.challengerScore : snapshot.challengeeScore,
        opponent: seat === 'challenger' ? snapshot.challengeeScore : snapshot.challengerScore,
      }
    : { me: game.myScore, opponent: game.opponentScore };

  const winner = decided?.winner ?? (live ? snapshot.winner : null);
  const outcomeFromApi =
    game.outcome === undefined ? null : game.outcome === 'win' ? seat : opponentSeat;

  let phase: RpsPhase;
  let closesAt: string | null = null;
  let lastCycleResult: RpsCycleResult | undefined;

  switch (state) {
    case 'Created':
      phase = 'waiting';
      break;
    case 'Finished':
      phase = 'match_result';
      lastCycleResult = cycles.at(-1);
      break;
    case 'Cancelled':
      phase = 'cancelled';
      break;
    case 'Fallback':
      // The grace period is run by the API's outage clock, which a client
      // cannot see; by the time the room says `Fallback` it has been applied.
      phase = 'fallback';
      break;
    default: {
      if (announced !== null) {
        phase = 'cycle_result';
        // The announcement decides *which* cycle and *when*; the record
        // decides what the line is. P84c's banter is written by a job after
        // the decision committed, so the `cycle_resolved` message that opened
        // this sheet was very often sent before there was a line — and the
        // room fills one into its synced `cycles` a moment later (ADR-098,
        // "the one field of a resolved cycle that can arrive late"). Reading
        // only the message would mean the line never reached a reader at all.
        const recorded = live
          ? snapshot.cycles.find((cycle) => cycle.cycleNo === announced.cycleNo)
          : undefined;
        lastCycleResult = resultFor(seat, {
          ...announced,
          banter: announced.banter ?? recorded?.banter ?? null,
        });
        break;
      }
      const roomPhase = live ? snapshot.phase : undefined;
      const bothCommitted = roomPhase === 'reveal' || (myCommitted && (theirs?.committed ?? false));
      phase = bothCommitted ? 'reveal' : 'commit';
      closesAt = live ? snapshot.closesAt : (game.currentCycle?.closesAt ?? null);
    }
  }

  const cycleNo = live ? snapshot.cycleNo : (game.currentCycle?.cycleNo ?? 0);

  return {
    gameId: game.id,
    eventId: game.eventId,
    eventTitle: presentation.eventTitle,
    phase,
    cycleNo,
    bestOf,
    closesAt,
    scores,
    myCommit: myRevealed ? 'revealed' : myCommitted ? 'committed' : 'none',
    opponentConnected: theirs?.connected ?? false,
    opponentCommitted: theirs?.committed ?? false,
    me: withBadge(presentation.me, mine?.badge, input.badgeOf),
    opponent: withBadge(presentation.opponent, theirs?.badge, input.badgeOf),
    ...(presentation.stake === undefined ? {} : { stake: presentation.stake }),
    ...(lastCycleResult === undefined ? {} : { lastCycleResult }),
    cycles,
    ...(phase === 'match_result'
      ? { finalResult: finalResultFor(seat, winner ?? outcomeFromApi) }
      : {}),
    ...(state === 'Fallback' && live && snapshot.fallbackReason !== null
      ? { fallbackReason: snapshot.fallbackReason }
      : {}),
    renderMode: input.renderMode,
    skins: {
      arena: skinOf(mine?.arenaSkin ?? null),
      ...(input.glowOf === undefined
        ? {}
        : {
            glow: {
              me: input.glowOf(mine?.skin ?? null),
              opponent: input.glowOf(theirs?.skin ?? null),
            },
          }),
    },
    ...(phase === 'match_result'
      ? victoryOf(live ? snapshot : null, winner ?? outcomeFromApi)
      : {}),
  };
}

/**
 * The match winner's equipped animation. Only the room knows what a seat has
 * equipped, so a page drawn from the API alone plays none; an id this build
 * does not know plays none either.
 */
function victoryOf(
  snapshot: RpsRoomStateSnapshot | null,
  winner: RpsSeat | null,
): { victory?: RpsViewState['victory'] } {
  if (snapshot === null || winner === null) return {};
  const parsed = RpsVictoryAnimationSchema.safeParse(snapshot[winner].victoryAnimation);
  return parsed.success ? { victory: parsed.data } : {};
}

/*
 * ---------------------------------------------------------------------------
 * The scene's pose
 * ---------------------------------------------------------------------------
 */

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
  /** The arena skin **id**; each client resolves it against its own palette. */
  readonly skin: string;
  /**
   * Each hand's `skin` SKU (P102c), `null` for the arena's own glow. The ring
   * is lit by the viewer's.
   */
  readonly glow: { readonly me: string | null; readonly opponent: string | null };
}

/** Below this fraction the ring is urgent — the same tenth `CountdownRing` uses. */
export const RPS_RING_URGENT_FRACTION = 0.1;

const IDLE: HandPose = { kind: null, sealed: false, shown: false, lit: 'none' };
const NO_GLOW: ScenePose['glow'] = { me: null, opponent: null };

/**
 * What the 3D scene should look like for a view state.
 *
 * Pure, so the scene's every state is a unit test without a GL context: a
 * scene component applies a pose to its meshes and nothing else. A lit hand
 * is lit because `lastCycleResult.outcome` says so, and a raised hand is
 * raised because the server named a winner.
 */
export function poseFor(
  state: RpsViewState,
  cycleSeconds: number,
  now: number,
  localPick: RpsHandKind | null,
): ScenePose {
  const skin = state.skins.arena;
  const glow = state.skins.glow ?? NO_GLOW;
  const ring = ringFraction(state.closesAt, cycleSeconds, now);
  const urgent = ring !== null && ring < RPS_RING_URGENT_FRACTION;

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
        glow,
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
        glow,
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
        glow,
      };
    }
    case 'waiting':
      return { me: IDLE, opponent: IDLE, ring: null, urgent: false, mood: 'waiting', skin, glow };
    default:
      return { me: IDLE, opponent: IDLE, ring: null, urgent: false, mood: 'over', skin, glow };
  }
}

/** The fraction of the server's window still to run, from `now`. */
export function ringFraction(
  closesAt: string | null,
  cycleSeconds: number,
  now: number,
): number | null {
  if (closesAt === null || cycleSeconds <= 0) return null;
  const deadline = Date.parse(closesAt);
  if (Number.isNaN(deadline)) return null;
  const remaining = Math.max(0, (deadline - now) / 1000);
  return Math.min(1, remaining / cycleSeconds);
}

/*
 * ---------------------------------------------------------------------------
 * Which arena
 * ---------------------------------------------------------------------------
 */

export interface RenderModeInput {
  /** `rps.render_mode`, read from `GET /games/:gameId` — what the platform wants. */
  readonly rule: RpsRenderMode;
  /** The viewer asked the OS for reduced motion (WCAG 2.3.3). */
  readonly reducedMotion: boolean;
  /** The device could not build a GL context. */
  readonly glUnavailable: boolean;
  /** The viewer chose the 2D view — a remembered preference, never a rule. */
  readonly prefer2d: boolean;
}

export interface RenderModeChoice {
  /** The arena to draw. */
  readonly mode: RpsRenderMode;
  /** Whether the toggle between the two is worth offering at all. */
  readonly canDraw3d: boolean;
}

/**
 * The 2D fallback is the config row, reduced motion, a missing GL context, or
 * the viewer's choice — never a device heuristic (PRD §12 q353). One function
 * for both clients, so "why am I seeing the flat arena?" has one answer.
 */
export function chooseRenderMode(input: RenderModeInput): RenderModeChoice {
  const canDraw3d = input.rule === '3d' && !input.reducedMotion && !input.glUnavailable;
  return { mode: canDraw3d && !input.prefer2d ? '3d' : '2d', canDraw3d };
}
