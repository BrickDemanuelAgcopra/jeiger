/* oxlint-disable no-await-in-loop -- the log appends inside a decision are
   ordered deliberately; the log's whole value is that it says what happened
   first. */
/**
 * The RPS domain — PDD §9.1's lifecycle and §9.2's authoritative timers
 * (`RPS-3`, `RPS-5`, `RPS-6`; P58, ADR-066).
 *
 * **The room is a view; this is the truth.** PDD §9.2 says so outright, and it
 * is the sentence the whole file is arranged around: every deadline is a
 * PostgreSQL column, every decision is taken under `SELECT … FOR UPDATE` on the
 * game row, and a delayed job resolves a closed window whether or not a
 * Colyseus room ever existed. `apps/game` (P59) will call the same methods
 * through the internal endpoints; it decides nothing itself.
 *
 * ## Every decision has the same shape
 *
 * Lock the game, re-read it, ask a pure function in `@jeiger/contracts` what
 * follows, write the answer, append to the log. The rules — who beats whom,
 * what a missing pick means, when the match is over — are not in this file at
 * all; they are in `contracts/src/rps.ts`, because `apps/game` and the three
 * clients have to agree with the server about a result that decides who pays
 * for a date.
 *
 * ## The clock is a parameter
 *
 * Every method takes `now` from one place (`Date`), and the ones that decide
 * take it as an argument so a test can run a whole match through a fake clock
 * without waiting thirty real minutes. That is what makes the forfeit and
 * fallback paths testable at all.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { InjectRedis } from '../../infra/redis/redis.decorators.js';
import {
  isReplayed,
  matchWinner,
  nextRpsGameState,
  resolveCycle,
  RpsGameStateSchema,
  scoreAfter,
  verifyRpsReveal,
  type RpsFallbackReason,
  type RpsGameState,
  type RpsHandKind,
  type RpsRoomView,
  type RpsScore,
  type RpsSeat,
} from '@jeiger/contracts';

import type { RedisKeyValue } from '../../infra/redis/redis.types.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { RPS_BINDING, type RpsBindingPort } from '../costshare/binding/rps-binding.port.js';
import { RpsGameRow } from './entities/rps-game.entity.js';
import { GameEvents } from './game.events.js';
import { CYCLE_CLOSE_JOB, GAME_FORFEIT_QUEUE, type CycleCloseJob } from './game.jobs.js';
import { GameHeartbeatService } from './outage/game-heartbeat.service.js';
import { RpsGameLogService, type RpsLogEntry } from './rps-game-log.service.js';
import { toRoomView } from './room-view.js';
import { RpsGameStore } from './rps-game.store.js';

/** Why a caller was refused. The controller maps these onto statuses. */
export type GameRefusalReason =
  | 'not_found'
  | 'not_a_player'
  | 'not_in_progress'
  | 'no_open_cycle'
  | 'window_closed'
  | 'already_committed'
  | 'not_committed'
  | 'already_revealed'
  | 'forged_reveal';

export class GameRefusedError extends Error {
  constructor(
    readonly reason: GameRefusalReason,
    message: string,
  ) {
    super(message);
    this.name = 'GameRefusedError';
  }
}

const refuse = (reason: GameRefusalReason, message: string): GameRefusedError =>
  new GameRefusedError(reason, message);

/** The Redis mirror of a cycle deadline (PDD §9.2). A hint, never the truth. */
const deadlineKey = (gameId: string): string => `rps:deadline:${gameId}`;

/**
 * What `reveal`'s transaction returns when the reveal was forged.
 *
 * A sentinel rather than a throw, because the rejection must be **committed**
 * before the caller is refused — see the branch that returns it.
 */
const FORGED = Symbol('rps:forged-reveal');

@Injectable()
export class GameService {
  private readonly logger = new Logger(GameService.name);

  constructor(
    private readonly store: RpsGameStore,
    private readonly log: RpsGameLogService,
    private readonly config: ConfigStore,
    private readonly queues: QueueService,
    private readonly events: GameEvents,
    private readonly heartbeat: GameHeartbeatService,
    @Inject(RPS_BINDING) private readonly binding: RpsBindingPort,
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
  ) {}

  /*
   * ---------------------------------------------------------------- creating
   */

  /**
   * PDD §9.1: an accepted challenge becomes a game.
   *
   * `best_of` and `cycle_minutes` are frozen onto the row here, for the reason
   * the entity's header gives: an administrator editing the config at noon must
   * not change the rules of a match already being played.
   *
   * P61 owns the accept/reject form that calls this; the game module owns what
   * a game *is*.
   */
  async create(input: {
    readonly eventId: string;
    readonly challengerId: string;
    readonly challengeeId: string;
  }): Promise<RpsGameRow> {
    const [bestOf, cycleMinutes] = await Promise.all([
      this.config.get('rps.best_of', {}),
      this.config.get('rps.cycle_minutes', {}),
    ]);

    const game = await this.store.transaction(async (manager) => {
      const existing = await this.store.findByEvent(input.eventId, manager);
      // One game per event (PDD §9.2 matchmakes by event id). A second accept
      // is the same game, not a second one.
      if (existing !== null) return existing;
      return this.store.insertGame({ ...input, bestOf, cycleMinutes }, manager);
    });

    /*
     * Seq 0 is reserved for this one entry, which is why `rps_games.log_seq`
     * starts at 0 and `nextSeq` hands out 1 first. It is written after the
     * commit rather than inside it — there is no lock to allocate under yet,
     * and a game has exactly one `game_created`.
     */
    await this.log.append({
      gameId: game.id,
      seq: 0,
      kind: 'game_created',
      detail: `best_of=${String(bestOf)} cycle_minutes=${String(cycleMinutes)}`,
    });
    await this.events.created(game);
    return game;
  }

  /** The game, or `undefined`. */
  byId(gameId: string): Promise<RpsGameRow | null> {
    return this.store.findById(gameId);
  }

  byEvent(eventId: string): Promise<RpsGameRow | null> {
    return this.store.findByEvent(eventId);
  }

  /**
   * What the Colyseus room is told (P59) — see `room-view.ts` for why it is so
   * little. Read without a lock: the room is a view, and a view one commit
   * behind is corrected by the next read, whereas a lock taken on every poll
   * from a thousand rooms would queue behind the decisions it is watching.
   */
  async roomView(gameId: string): Promise<RpsRoomView | undefined> {
    const game = await this.store.findById(gameId);
    if (game === null) return undefined;
    return toRoomView(game, await this.store.cyclesOf(game.id));
  }

  /**
   * One cycle as the caller's own screen reads it.
   *
   * Seat-relative, and it never carries the opponent's commit: a commit is a
   * hash, but it is a hash of a three-member set, and handing it to the other
   * player before they have revealed would undo the whole point of committing.
   */
  async cycleView(
    game: RpsGameRow,
    seat: RpsSeat,
    cycleNo: number,
  ): Promise<
    | {
        readonly cycleNo: number;
        readonly opensAt: string;
        readonly closesAt: string;
        readonly committed: boolean;
        readonly revealed: boolean;
        readonly result?: unknown;
      }
    | undefined
  > {
    const cycle = await this.store.cycle(game.id, cycleNo);
    if (cycle === null) return undefined;
    const mine =
      seat === 'challenger'
        ? { commit: cycle.p1Commit, reveal: cycle.p1Reveal }
        : { commit: cycle.p2Commit, reveal: cycle.p2Reveal };
    return {
      cycleNo: cycle.cycleNo,
      opensAt: cycle.opensAt.toISOString(),
      closesAt: cycle.closesAt.toISOString(),
      committed: mine.commit !== null,
      revealed: mine.reveal !== null,
      ...(cycle.result === null || cycle.result === undefined ? {} : { result: cycle.result }),
    };
  }

  /*
   * ----------------------------------------------------------------- playing
   */

  /**
   * Open the first cycle — `Created → InProgress` — or the next one.
   *
   * Idempotent under the lock: a game whose current cycle is still open is
   * returned unchanged, so two clients joining a room at once open one window
   * between them.
   */
  async start(gameId: string, now = new Date()): Promise<RpsGameRow | undefined> {
    return this.store.transaction(async (manager) => {
      const game = await this.store.lockGame(gameId, manager);
      if (game === undefined) return undefined;

      if (game.state === 'InProgress') {
        const open = await this.openCycleOf(game, manager);
        if (open !== undefined) return game;
      }

      const next = nextRpsGameState(game.state, 'start');
      if (next === null && game.state !== 'InProgress') return game;

      return this.openNextCycle(game, { manager, now, startingGame: next !== null });
    });
  }

  /**
   * `RPS-6` — seal a pick. The hash only; the pick itself stays on the client
   * until both commits are in, which is the whole point of committing.
   */
  async commit(input: {
    readonly gameId: string;
    readonly userId: string;
    readonly commit: string;
    readonly now?: Date;
  }): Promise<{ readonly cycleNo: number; readonly bothCommitted: boolean }> {
    const now = input.now ?? new Date();
    return this.store.transaction(async (manager) => {
      const { game, seat, cycle } = await this.openPosition(
        input.gameId,
        input.userId,
        manager,
        now,
      );
      const columns = seat === 'challenger' ? cycle.p1Commit : cycle.p2Commit;
      if (columns !== null) throw refuse('already_committed', 'You have already committed a pick.');

      await this.store.saveCommit(
        { gameId: game.id, cycleNo: cycle.cycleNo, seat, commit: input.commit },
        manager,
      );
      await this.appendLog(game.id, manager, {
        kind: 'commit',
        cycleNo: cycle.cycleNo,
        seat,
        actorId: input.userId,
        commitHash: input.commit,
      });

      const bothCommitted =
        (seat === 'challenger' ? input.commit : cycle.p1Commit) !== null &&
        (seat === 'challengee' ? input.commit : cycle.p2Commit) !== null;
      return { cycleNo: cycle.cycleNo, bothCommitted };
    });
  }

  /**
   * `RPS-6` — reveal, and prove it was what was sealed.
   *
   * A reveal that does not hash to the commit is **refused and logged**
   * (`reveal_rejected`): a forged reveal is exactly the entry somebody
   * reviewing a match will want to find, and a log of only honest moves could
   * not show that the anti-cheat ever did anything.
   *
   * When the second reveal lands, the cycle resolves in the same transaction —
   * the players are both there and waiting, and deferring it to the deadline
   * job would make a decided match look undecided for up to thirty minutes.
   */
  async reveal(input: {
    readonly gameId: string;
    readonly userId: string;
    readonly pick: RpsHandKind;
    readonly nonce: string;
    readonly now?: Date;
  }): Promise<{ readonly cycleNo: number; readonly resolved: boolean }> {
    const now = input.now ?? new Date();
    const outcome = await this.store.transaction(async (manager) => {
      const { game, seat, cycle } = await this.openPosition(
        input.gameId,
        input.userId,
        manager,
        now,
      );

      const commit = seat === 'challenger' ? cycle.p1Commit : cycle.p2Commit;
      if (commit === null) throw refuse('not_committed', 'Commit a pick before revealing it.');
      const already = seat === 'challenger' ? cycle.p1Reveal : cycle.p2Reveal;
      if (already !== null) throw refuse('already_revealed', 'You have already revealed.');

      if (!verifyRpsReveal({ commit, pick: input.pick, nonce: input.nonce })) {
        /*
         * The rejection is recorded, and then the transaction **commits**.
         *
         * Throwing from here would roll the transaction back — which rolls back
         * the `log_seq` allocation but not the Cassandra write that already
         * used it, so a second forged reveal would be handed the same number
         * and silently overwrite the first one's entry. Three attempts would
         * leave one row. The integration suite found precisely that.
         *
         * Nothing else in this branch writes: the reveal columns are untouched,
         * so the player's commit is still unspent and their honest reveal is
         * still accepted. The refusal is raised by the caller below, outside
         * the transaction.
         */
        await this.appendLog(game.id, manager, {
          kind: 'reveal_rejected',
          cycleNo: cycle.cycleNo,
          seat,
          actorId: input.userId,
          commitHash: commit,
          pick: input.pick,
          nonce: input.nonce,
          detail: 'sha256(pick||nonce) did not match the commit',
        });
        return FORGED;
      }

      await this.store.saveReveal(
        { gameId: game.id, cycleNo: cycle.cycleNo, seat, pick: input.pick, nonce: input.nonce },
        manager,
      );
      await this.appendLog(game.id, manager, {
        kind: 'reveal',
        cycleNo: cycle.cycleNo,
        seat,
        actorId: input.userId,
        commitHash: commit,
        pick: input.pick,
        nonce: input.nonce,
      });

      const other = seat === 'challenger' ? cycle.p2Reveal : cycle.p1Reveal;
      if (other === null) return { cycleNo: cycle.cycleNo, resolved: false };

      await this.decideCycle(game, cycle.cycleNo, manager, now);
      return { cycleNo: cycle.cycleNo, resolved: true };
    });

    if (outcome === FORGED) {
      throw refuse('forged_reveal', 'That reveal does not match what you committed.');
    }
    return outcome;
  }

  /*
   * --------------------------------------------------------------- deadlines
   */

  /**
   * The window closed — PDD §9.2's "resolve forfeits even if no client is
   * connected".
   *
   * Called by the delayed job, and by the outage sweep. It re-reads under the
   * lock and does nothing unless this cycle is still the open one and its
   * deadline really has passed: a superseded job (the cycle resolved early when
   * both revealed) is a no-op, not a wrong forfeit. The
   * `InviteExpiryProcessor` rule, and the reason the job carries `closesAt`.
   */
  async closeCycle(job: CycleCloseJob, now = new Date()): Promise<void> {
    await this.store.transaction(async (manager) => {
      const game = await this.store.lockGame(job.gameId, manager);
      if (game === undefined || game.state !== 'InProgress') return;

      const cycle = await this.store.cycle(job.gameId, job.cycleNo, manager);
      if (cycle === null || cycle.resolvedAt !== null) return;
      if (cycle.closesAt.getTime() !== new Date(job.closesAt).getTime()) {
        // The window was extended or replaced since this job was scheduled.
        return;
      }
      if (cycle.closesAt.getTime() > now.getTime()) return;

      /*
       * PDD §9.2's availability rule comes first.
       *
       * Forfeiting a window nobody could play in would punish a player for the
       * platform's outage, so if the game server has been unreachable for
       * longer than the grace, the fallback is the honest answer rather than a
       * forfeit.
       */
      if (await this.outageExceedsGrace(game, now)) {
        await this.fallBack(game, 'server_outage', manager, now);
        return;
      }

      await this.decideCycle(game, cycle.cycleNo, manager, now);
    });
  }

  /*
   * ----------------------------------------------------------------- outages
   */

  /** Has the game server been unreachable for longer than the grace? */
  async outageExceedsGrace(game: RpsGameRow, now = new Date()): Promise<boolean> {
    const graceMinutes = await this.config.get('rps.outage_grace_minutes', {});
    const lastSeen = await this.heartbeat.lastSeenAt();

    /*
     * The clock runs from the later of the last heartbeat and the game's start.
     *
     * A deployment with no game server at all — which is every deployment until
     * P59 — has never recorded a heartbeat, and measuring from "never" would
     * fall every game back the instant it was created. Measuring from the start
     * says the honest thing instead: the server has been unavailable to *this
     * game* for the whole of its life, and after the grace that is exactly what
     * PDD §9.2 describes.
     */
    const since = Math.max(
      lastSeen?.getTime() ?? 0,
      game.startedAt?.getTime() ?? game.createdAt.getTime(),
    );
    return now.getTime() - since >= graceMinutes * 60_000;
  }

  /**
   * PDD §9.2 — the event confirms on `FIFTY_FIFTY` so that confirmation never
   * blocks on the game.
   *
   * Public because the scheduled sweep calls it for a game whose deadline is
   * still hours away; `closeCycle` calls it for one whose deadline arrived
   * during an outage.
   */
  async fallBack(
    game: RpsGameRow,
    reason: RpsFallbackReason,
    manager: EntityManager,
    now = new Date(),
  ): Promise<boolean> {
    const next = nextRpsGameState(game.state, 'fall_back');
    if (next === null) return false;

    const bound = await this.binding.fallBackToFiftyFifty(
      { eventId: game.eventId, reason },
      manager,
    );

    await this.store.updateGame(
      game.id,
      { state: next, fallbackReason: reason, fallbackAt: now, decidedAt: now },
      manager,
    );
    await this.appendLog(game.id, manager, {
      kind: 'fallback',
      reason,
      detail: `event ${game.eventId} → ${bound.state} on FIFTY_FIFTY`,
    });
    await this.clearDeadlineMirror(game.id);

    this.logger.warn(
      `game ${game.id} fell back (${reason}); event ${game.eventId} → ${bound.state}`,
    );
    await this.events.fellBack(game, reason);
    return true;
  }

  /** Every live game whose server has been away too long. Used by the sweep. */
  async sweepOutages(now = new Date()): Promise<number> {
    const live = await this.store.liveGames();
    let fellBack = 0;
    for (const candidate of live) {
      if (!(await this.outageExceedsGrace(candidate, now))) continue;
      const moved = await this.store.transaction(async (manager) => {
        const game = await this.store.lockGame(candidate.id, manager);
        if (game === undefined) return false;
        return this.fallBack(game, 'server_outage', manager, now);
      });
      if (moved) fellBack += 1;
    }
    return fellBack;
  }

  /*
   * ---------------------------------------------------------------- internals
   */

  /** The game, the caller's seat and the open cycle — or a refusal saying which. */
  private async openPosition(
    gameId: string,
    userId: string,
    manager: EntityManager,
    now: Date,
  ): Promise<{
    readonly game: RpsGameRow;
    readonly seat: RpsSeat;
    readonly cycle: NonNullable<Awaited<ReturnType<RpsGameStore['cycle']>>>;
  }> {
    const game = await this.store.lockGame(gameId, manager);
    if (game === undefined) throw refuse('not_found', 'No such game.');

    const seat = RpsGameStore.seatOf(game, userId);
    if (seat === undefined) throw refuse('not_a_player', 'You are not in this game.');
    if (game.state !== 'InProgress') {
      throw refuse('not_in_progress', 'This game is not being played.');
    }

    const cycle = await this.openCycleOf(game, manager);
    if (cycle === undefined) throw refuse('no_open_cycle', 'No pick window is open.');
    if (cycle.closesAt.getTime() <= now.getTime()) {
      // A late reveal is not a reveal (PDD §9.2). The deadline job will resolve
      // this window; accepting a pick after it closed would let a player who
      // watched the other reveal answer it.
      throw refuse('window_closed', 'That pick window has closed.');
    }
    return { game, seat, cycle };
  }

  private async openCycleOf(game: RpsGameRow, manager: EntityManager) {
    if (game.currentCycle === 0) return undefined;
    const cycle = await this.store.cycle(game.id, game.currentCycle, manager);
    return cycle === null || cycle.resolvedAt !== null ? undefined : cycle;
  }

  /**
   * Resolve the current cycle and, if it decided the match, bind the result.
   *
   * The one place a cycle's outcome is written, reached from both the second
   * reveal and the deadline job, so the two can never disagree — the shared
   * `lapseRound` arrangement P47 used for the same reason.
   */
  private async decideCycle(
    game: RpsGameRow,
    cycleNo: number,
    manager: EntityManager,
    now: Date,
  ): Promise<void> {
    const cycle = await this.store.cycle(game.id, cycleNo, manager);
    if (cycle === null || cycle.resolvedAt !== null) return;

    const [policy, doubleNoPicks] = await Promise.all([
      this.config.get('rps.double_no_pick', {}),
      this.store.doubleNoPickCount(game.id, manager),
    ]);

    const picks = RpsGameStore.picksOf(cycle);
    const resolution = resolveCycle({ ...picks, policy, doubleNoPicksSoFar: doubleNoPicks });

    await this.store.resolveCycleRow({ gameId: game.id, cycleNo, resolution, at: now }, manager);
    await this.appendLog(game.id, manager, {
      kind: 'cycle_resolved',
      cycleNo,
      reason: resolution.reason,
      outcome: 'winner' in resolution ? (resolution.winner ?? 'draw') : resolution.kind,
    });

    if (resolution.kind === 'cancel') {
      await this.cancel(game, 'double_no_pick', manager, now);
      return;
    }

    if (resolution.kind === 'match_forfeit') {
      await this.decide(game, resolution.winner, manager, now, { forfeit: true });
      return;
    }

    const score = scoreAfter(game.score as RpsScore, resolution);
    const winner = matchWinner(score, game.bestOf);

    if (winner !== null) {
      await this.store.updateGame(game.id, { score }, manager);
      await this.decide({ ...game, score }, winner, manager, now, {
        forfeit: resolution.kind === 'forfeit',
      });
      return;
    }

    // Still running: score it and open the next window. A replayed cycle scores
    // nothing but still consumes a cycle number — the row is the evidence it
    // happened.
    await this.store.updateGame(game.id, { score }, manager);
    void isReplayed(resolution);
    await this.openNextCycle({ ...game, score }, { manager, now, startingGame: false });
  }

  /** Open cycle `n + 1`, mirror its deadline and schedule the job that closes it. */
  private async openNextCycle(
    game: RpsGameRow,
    options: {
      readonly manager: EntityManager;
      readonly now: Date;
      readonly startingGame: boolean;
    },
  ): Promise<RpsGameRow> {
    const { manager, now } = options;
    const cycleNo = game.currentCycle + 1;
    const closesAt = new Date(now.getTime() + game.cycleMinutes * 60_000);

    await this.store.insertCycle({ gameId: game.id, cycleNo, opensAt: now, closesAt }, manager);
    await this.store.updateGame(
      game.id,
      {
        currentCycle: cycleNo,
        ...(options.startingGame ? { state: 'InProgress' as RpsGameState, startedAt: now } : {}),
      },
      manager,
    );
    await this.appendLog(game.id, manager, {
      kind: 'cycle_opened',
      cycleNo,
      detail: `closes_at=${closesAt.toISOString()}`,
    });

    await this.mirrorDeadline(game.id, closesAt, now);
    await this.scheduleClose(
      { gameId: game.id, cycleNo, closesAt: closesAt.toISOString() },
      closesAt,
      now,
    );
    await this.events.cycleOpened(game, cycleNo, closesAt);

    return {
      ...game,
      currentCycle: cycleNo,
      state: options.startingGame ? 'InProgress' : game.state,
    };
  }

  /** `RPS-5` — the match is decided, so the cost share binds and the event confirms. */
  private async decide(
    game: RpsGameRow,
    winner: RpsSeat,
    manager: EntityManager,
    now: Date,
    options: { readonly forfeit: boolean },
  ): Promise<void> {
    const next = nextRpsGameState(game.state, 'decide');
    if (next === null) return;

    const winnerId = RpsGameStore.userOf(game, winner);
    const loserId = RpsGameStore.userOf(
      game,
      winner === 'challenger' ? 'challengee' : 'challenger',
    );

    const bound = await this.binding.bindResult(
      { eventId: game.eventId, winnerUserId: winnerId, loserUserId: loserId },
      manager,
    );

    await this.store.updateGame(
      game.id,
      {
        state: next,
        winnerId,
        decidedAt: now,
        ...(options.forfeit ? { forfeitedBy: loserId } : {}),
      },
      manager,
    );
    await this.appendLog(game.id, manager, {
      kind: 'match_decided',
      outcome: winner,
      detail: `winner=${winnerId} loser=${loserId} event=${game.eventId} → ${bound.state}`,
    });
    await this.clearDeadlineMirror(game.id);

    this.logger.log(`game ${game.id} decided: ${winnerId} beat ${loserId}; event → ${bound.state}`);
    await this.events.result(game, { winnerId, loserId, byForfeit: options.forfeit });
  }

  /** The game ends with nothing decided (`rps.double_no_pick = 'cancel'`). */
  private async cancel(
    game: RpsGameRow,
    reason: string,
    manager: EntityManager,
    now: Date,
  ): Promise<void> {
    const next = nextRpsGameState(game.state, 'cancel');
    if (next === null) return;

    await this.store.updateGame(game.id, { state: next, decidedAt: now }, manager);
    await this.appendLog(game.id, manager, { kind: 'cancelled', reason });
    await this.clearDeadlineMirror(game.id);

    /*
     * The event is deliberately left where it is.
     *
     * PDD §9.1 cancels the *game*, and the cost share is still `RPS_CHALLENGE`
     * with nothing bound — which leaves the event `PartiallyAccepted` until its
     * invitations expire (`CS-7`) or the organizer chooses another scheme.
     * Cancelling the event here would be this module deciding something PDD
     * gives to cost-share; PRD §12 carries the question.
     */
    this.logger.log(
      `game ${game.id} cancelled (${reason}); event ${game.eventId} left as it stands`,
    );
  }

  /** The next sequence number for this game's log, and the append. */
  private async appendLog(
    gameId: string,
    manager: EntityManager,
    entry: Omit<RpsLogEntry, 'gameId' | 'seq'>,
  ): Promise<void> {
    const seq = await this.nextSeq(gameId, manager);
    await this.log.append({ ...entry, gameId, seq });
  }

  /**
   * Allocate this game's next log sequence number.
   *
   * `UPDATE … SET log_seq = log_seq + 1 RETURNING log_seq`, inside the
   * transaction that already holds `SELECT … FOR UPDATE` on the game row. Two
   * callers therefore cannot be handed the same number, and neither can two
   * *processes* — which is the case that matters, because `api-core` serves the
   * commits and reveals while `api-worker` runs the deadline job, and they
   * share nothing but the database.
   *
   * It is a column rather than something derived because nothing else can
   * answer it safely. Counting what came before — the cycles, or the log
   * itself — means a cold process must guess how many entries a cycle can hold,
   * and a cycle holds an unbounded number: every refused reveal is an entry, and
   * refusing reveals is exactly what an attacker does. A guess that is too small
   * lets one process allocate a number another has already used, which in a
   * table whose INSERT is an upsert means **silently replacing an entry in the
   * log that exists to prove the match was fair**.
   *
   * The cost is that `seq` is dense only while every append succeeds: the log is
   * best-effort (a Cassandra blip must not stop a game), so a failed append
   * consumes its number and leaves a gap. That is the intended trade — a visible
   * gap is a far better failure than an ambiguous order.
   */
  private async nextSeq(gameId: string, manager: EntityManager): Promise<number> {
    /*
     * Wrapped in a CTE: a bare `UPDATE … RETURNING` through `manager.query`
     * comes back as `[rows, affected]`, so reading `[0].log_seq` off it yields
     * `undefined` — and a sequence that silently degrades to one number would
     * make every entry overwrite the last. The P50 rule, and the integration
     * suite caught it doing exactly that.
     */
    const rows = (await manager.query(
      `WITH bumped AS (
         UPDATE rps_games SET log_seq = log_seq + 1 WHERE id = $1 RETURNING log_seq
       )
       SELECT log_seq FROM bumped`,
      [gameId],
    )) as { log_seq: number }[];

    const seq = rows[0]?.log_seq;
    if (seq === undefined) {
      // The game row is gone mid-transaction, which cannot happen under its own
      // lock. Refusing beats guessing a number that might already be in use.
      throw new Error(`cannot allocate a log sequence for game ${gameId}`);
    }
    return Number(seq);
  }

  /** PDD §9.2's Redis TTL mirror of the deadline. A hint for the room. */
  private async mirrorDeadline(gameId: string, closesAt: Date, now: Date): Promise<void> {
    const seconds = Math.max(1, Math.ceil((closesAt.getTime() - now.getTime()) / 1000));
    try {
      await this.redis.set(deadlineKey(gameId), closesAt.toISOString(), 'EX', seconds);
    } catch (error) {
      // A mirror that did not get written costs a room one database read.
      this.logger.warn(
        `deadline mirror for ${gameId} not written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async clearDeadlineMirror(gameId: string): Promise<void> {
    try {
      await this.redis.del(deadlineKey(gameId));
    } catch {
      // It expires on its own.
    }
  }

  /**
   * The delayed job that closes this window.
   *
   * Its id is the game, the cycle and the instant, so a redelivery is the same
   * job and a rescheduled window is a different one — the `idempotencyKey`
   * arrangement `QueueService.add` documents.
   */
  private async scheduleClose(job: CycleCloseJob, closesAt: Date, now: Date): Promise<void> {
    try {
      await this.queues.add(GAME_FORFEIT_QUEUE, CYCLE_CLOSE_JOB, job, {
        delay: Math.max(0, closesAt.getTime() - now.getTime()),
        idempotencyKey: `${job.gameId}:${String(job.cycleNo)}:${job.closesAt}`,
      });
    } catch (error) {
      this.logger.error(
        `could not schedule the close of ${job.gameId} cycle ${String(job.cycleNo)}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Narrowing helper for a state read back out of the database. */
  static parseState(value: string): RpsGameState {
    return RpsGameStateSchema.parse(value);
  }
}
