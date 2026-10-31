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
 * ## Nothing leaves the process while the lock is held
 *
 * Every announcement a decision causes — the domain events, the notifications,
 * the countdown reminders, the metrics — is registered with `afterCommit` and runs once the
 * transaction has committed (`inTransaction`). Two reasons, one found by
 * measurement: a notification reads the event's title, and a read inside a
 * transaction that already holds a pooled connection needs a **second**
 * connection; P60's cycle-open burst put a hundred such transactions against a
 * twenty-connection pool and every one of them waited sixty seconds for a
 * connection the others held. And an announcement of a decision that then
 * rolled back would be a false statement. What stays inside is what must be
 * atomic with the row — the Redis deadline mirror and the close job, both of
 * which re-check the row before acting.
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
  type RpsFallbackReason,
  type RpsGameState,
  type RpsHandKind,
  type RpsRoomView,
  type RpsScore,
  type RpsSeat,
} from '@jeiger/contracts';
import { verifyRpsReveal } from '@jeiger/contracts/crypto';

import type { RedisKeyValue } from '../../infra/redis/redis.types.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  RPS_BINDING,
  type RpsBindingPort,
  type RpsBindingResult,
} from '../costshare/binding/rps-binding.port.js';
import { RpsBanterService } from './banter/rps-banter.service.js';
import { RpsGameRow } from './entities/rps-game.entity.js';
import { GameEvents } from './game.events.js';
import {
  CYCLE_BANTER_JOB,
  CYCLE_CLOSE_JOB,
  GAME_BANTER_QUEUE,
  GAME_FORFEIT_QUEUE,
  banterKey,
  type CycleBanterJob,
  type CycleCloseJob,
} from './game.jobs.js';
import { GameHeartbeatService } from './outage/game-heartbeat.service.js';
import { GameMetrics } from './game-metrics.js';
import { RpsReminders } from './reminders/rps-reminders.service.js';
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
    private readonly reminders: RpsReminders,
    private readonly metrics: GameMetrics,
    private readonly banter: RpsBanterService,
  ) {}

  /** Effects registered by the transaction that owns each manager. */
  private readonly pending = new WeakMap<EntityManager, (() => Promise<void>)[]>();

  /**
   * `store.transaction`, then whatever the transaction registered with
   * `afterCommit`, in order. A transaction that throws runs none of them: a
   * rolled-back decision announces nothing.
   */
  private async inTransaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    const effects: (() => Promise<void>)[] = [];
    const result = await this.store.transaction(async (manager) => {
      this.pending.set(manager, effects);
      try {
        return await work(manager);
      } finally {
        this.pending.delete(manager);
      }
    });
    for (const effect of effects) {
      try {
        await effect();
      } catch (error) {
        // Each effect already logs its own failures; this is the backstop, so a
        // throwing effect never turns a committed decision into a 500.
        this.logger.error(
          `an after-commit effect failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return result;
  }

  /**
   * Run `effect` after the transaction that owns `manager` commits.
   *
   * A manager this service did not open (a caller's own transaction) has no
   * queue, and the effect runs at once — the pre-P60 behaviour, kept for a
   * caller that owns its transaction boundary.
   */
  private async afterCommit(manager: EntityManager, effect: () => Promise<void>): Promise<void> {
    const queue = this.pending.get(manager);
    if (queue === undefined) {
      await effect();
      return;
    }
    queue.push(effect);
  }

  /*
   * ---------------------------------------------------------------- creating
   */

  /**
   * PDD §9.1: an accepted challenge becomes a game, and its first pick window
   * opens at once.
   *
   * `best_of` and `cycle_minutes` are frozen onto the row here, for the reason
   * the entity's header gives: an administrator editing the config at noon must
   * not change the rules of a match already being played.
   *
   * **Cycle 1 opens in the same transaction** (P60, PRD §12 q341, decided with
   * the product owner). P58 left it to the room, which calls `start` once both
   * players have joined; but a player who never opens the room then leaves the
   * game `Created` with no deadline, no reminder and no forfeit, and the event
   * never confirms — the one thing PRD §8 says game degradation must not do.
   * Opening it here gives every game a deadline from birth, so a no-show
   * forfeits under the rules that already exist. The room's `start` becomes an
   * idempotent no-op for such a game.
   *
   * P61 owns the accept/reject form that calls this; the game module owns what
   * a game *is*.
   */
  async create(
    input: {
      readonly eventId: string;
      readonly challengerId: string;
      readonly challengeeId: string;
    },
    now = new Date(),
  ): Promise<RpsGameRow> {
    const [bestOf, cycleMinutes] = await Promise.all([
      this.config.get('rps.best_of', {}),
      this.config.get('rps.cycle_minutes', {}),
    ]);

    const { game, created } = await this.inTransaction(async (manager) => {
      const existing = await this.store.findByEvent(input.eventId, manager);
      // One game per event (PDD §9.2 matchmakes by event id). A second accept
      // is the same game, not a second one — and opens nothing.
      if (existing !== null) return { game: existing, created: false };
      const inserted = await this.store.insertGame({ ...input, bestOf, cycleMinutes }, manager);
      // The lock every other writer takes, so the room's `start` arriving now
      // waits for this window rather than opening a second one.
      const locked = (await this.store.lockGame(inserted.id, manager)) ?? inserted;
      const opened = await this.openNextCycle(locked, {
        manager,
        now,
        startingGame: true,
        // `new.rps_accepted`, sent below, says the window is open (q342).
        announceCycle: false,
      });
      return { game: opened, created: true };
    });
    if (!created) return game;

    /*
     * Seq 0 is reserved for this one entry, which is why `rps_games.log_seq`
     * starts at 0 and `nextSeq` hands out 1 first — to the `cycle_opened` entry
     * the transaction above already wrote. It is written after the commit: a
     * game has exactly one `game_created`, and the log's order is its `seq`,
     * not the moment of the write.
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
    const cycles = await this.store.cyclesOf(game.id);

    /*
     * P84c: the second of the two places the trash-talk flag is asked. The
     * first is the job that writes a line; this is the read that renders one,
     * and ADR-097 §5 is why both exist — a kill switch that left a machine's
     * prose on two players' screens would not be one. It fails closed.
     *
     * Asked **only when there is a line to gate**, which is what keeps this
     * free in the state a thousand rooms are in: with the feature off nothing
     * has ever been written, so the ordinary poll costs the two reads above and
     * nothing more. The gates are cached, but a cached read is still a Redis
     * round trip per poll per room, and P59 measured what that scale does to a
     * shared connection.
     */
    const banter =
      cycles.some((cycle) => cycle.banter !== null) && (await this.banter.renderable());
    return toRoomView(game, cycles, { banter });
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
    return this.inTransaction(async (manager) => {
      const game = await this.store.lockGame(gameId, manager);
      if (game === undefined) return undefined;

      if (game.state === 'InProgress') {
        const open = await this.openCycleOf(game, manager);
        if (open !== undefined) return game;
      }

      const next = nextRpsGameState(game.state, 'start');
      if (next === null && game.state !== 'InProgress') return game;

      return this.openNextCycle(game, {
        manager,
        now,
        startingGame: next !== null,
        announceCycle: true,
      });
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
    const committed = await this.inTransaction(async (manager) => {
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
      return { cycleNo: cycle.cycleNo, bothCommitted, seat, closesAt: cycle.closesAt };
    });

    /*
     * PDD §9.2: "Reminders are cancelled when a pick is committed." After the
     * commit, so a rolled-back commit cancels nothing, and for this seat only —
     * the opponent may not have picked. Removal is hygiene;
     * `RpsReminders.deliver` re-checks the commit under the lock regardless.
     */
    await this.reminders.cancelFor({
      gameId: input.gameId,
      cycleNo: committed.cycleNo,
      closesAt: committed.closesAt,
      seat: committed.seat,
    });
    return { cycleNo: committed.cycleNo, bothCommitted: committed.bothCommitted };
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
    const outcome = await this.inTransaction(async (manager) => {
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
    await this.inTransaction(async (manager) => {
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
      const lagSeconds = (now.getTime() - cycle.closesAt.getTime()) / 1000;
      if (await this.outageExceedsGrace(game, now)) {
        await this.fallBack(game, 'server_outage', manager, now);
        await this.afterCommit(manager, async () => {
          this.metrics.deadlineLag(lagSeconds, 'fell_back');
        });
        return;
      }

      await this.decideCycle(game, cycle.cycleNo, manager, now);
      await this.afterCommit(manager, async () => {
        this.metrics.deadlineLag(lagSeconds, 'decided');
      });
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
    await this.afterCommit(manager, async () => {
      this.metrics.fellBack(reason);
    });
    await this.announceIfConfirmed(game, bound, manager);

    this.logger.warn(
      `game ${game.id} fell back (${reason}); event ${game.eventId} → ${bound.state}`,
    );
    await this.afterCommit(manager, async () => {
      await this.events.fellBack(game, reason);
    });
    return true;
  }

  /** Every live game whose server has been away too long. Used by the sweep. */
  async sweepOutages(now = new Date()): Promise<number> {
    const live = await this.store.liveGames();
    let fellBack = 0;
    for (const candidate of live) {
      if (!(await this.outageExceedsGrace(candidate, now))) continue;
      const moved = await this.inTransaction(async (manager) => {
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
    await this.afterCommit(manager, async () => {
      this.metrics.cycleResolved(resolution.kind);
    });
    /*
     * P84c's trash-talk line. `afterCommit` for this file's own rule — nothing
     * that needs a connection runs while the lock is held — and because a
     * rolled-back decision must generate nothing. Enqueued unconditionally:
     * whether the feature is on is `RpsBanterService`'s question, asked in the
     * worker where the flag can be re-read at the moment the line would be
     * written, and an enqueue that read a flag here would have to read it under
     * the lock as well.
     */
    await this.afterCommit(manager, async () => {
      await this.queues.add<CycleBanterJob>(
        GAME_BANTER_QUEUE,
        CYCLE_BANTER_JOB,
        { gameId: game.id, cycleNo },
        { idempotencyKey: banterKey({ gameId: game.id, cycleNo }) },
      );
    });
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
    await this.openNextCycle(
      { ...game, score },
      { manager, now, startingGame: false, announceCycle: true },
    );
  }

  /** Open cycle `n + 1`, mirror its deadline and schedule the job that closes it. */
  private async openNextCycle(
    game: RpsGameRow,
    options: {
      readonly manager: EntityManager;
      readonly now: Date;
      readonly startingGame: boolean;
      /** `false` only when opening the window is announced by something else (accepting). */
      readonly announceCycle: boolean;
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
    // `RPS-4`: T-10 / T-1 for both seats, removed per seat on commit — and,
    // with the announcement, only once this window has really been committed.
    await this.afterCommit(manager, async () => {
      await this.reminders.schedule({ game, cycleNo, opensAt: now, closesAt, now });
    });
    await this.afterCommit(manager, async () => {
      await this.events.cycleOpened(game, cycleNo, closesAt, {
        notify: options.announceCycle,
        now,
      });
    });

    return {
      ...game,
      currentCycle: cycleNo,
      ...(options.startingGame ? { state: 'InProgress' as RpsGameState, startedAt: now } : {}),
    };
  }

  /**
   * `RPS-5` — the match is decided, so the cost share binds the proposed shares
   * and asks the loser (TASK-211: the event confirms on their yes, not here).
   */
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
    await this.afterCommit(manager, async () => {
      this.metrics.matchEnded(options.forfeit ? 'forfeit' : 'decided');
    });

    this.logger.log(`game ${game.id} decided: ${winnerId} beat ${loserId}; event → ${bound.state}`);
    await this.afterCommit(manager, async () => {
      await this.events.result(game, { winnerId, loserId, byForfeit: options.forfeit });
    });
    await this.announceIfConfirmed(game, bound, manager);
  }

  /**
   * P75: the binding confirmed the event, so cost share announces it after
   * commit — `event.confirmed` (the venue's booking trigger, PDD §8.5) and the
   * Event funnel's `confirmed` step. Before P75 an RPS-confirmed Date Event
   * reached neither, and the venue of every such date was never asked.
   */
  private async announceIfConfirmed(
    game: RpsGameRow,
    bound: RpsBindingResult,
    manager: EntityManager,
  ): Promise<void> {
    // TASK-211: a binding asks rather than confirms; its question expires on the
    // existing invite-expiry job, enqueued once the asking has committed.
    const { answerBy } = bound;
    if (bound.applied && answerBy !== undefined) {
      await this.afterCommit(manager, async () => {
        await this.binding.scheduleAnswerExpiry(game.eventId, answerBy);
      });
    }
    if (!bound.applied || bound.state !== 'Confirmed') return;
    await this.afterCommit(manager, async () => {
      await this.binding.announceConfirmed(game.eventId);
    });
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
    await this.afterCommit(manager, async () => {
      this.metrics.matchEnded('cancelled');
    });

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
