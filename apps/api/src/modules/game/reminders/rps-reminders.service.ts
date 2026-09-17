/**
 * Countdown reminders — `RPS-4`'s "countdown reminders (e.g., T-10, T-1)" and
 * PDD §9.2's "Reminders are cancelled when a pick is committed" (P60, ADR-068).
 *
 * ## Three moments, one rule
 *
 * - **At cycle open**, `schedule` asks `rpsReminderSchedule` which offsets of
 *   `rps.reminders` fit this window and enqueues one delayed job per offset
 *   **per seat** on `game-forfeit`, beside the job that closes the window.
 * - **On commit**, `cancelFor` removes that seat's jobs. Only that seat's: the
 *   opponent has not picked and still needs reminding.
 * - **When a job runs**, `deliver` locks the game and re-checks everything a
 *   removal could have missed — a removal that failed because Redis blinked, a
 *   job that was already active, an offset an administrator edited between
 *   scheduling and committing, a window that resolved early or was replaced.
 *
 * The third is the guarantee and the second is hygiene. A delayed job that
 * outlives what it was for sends nothing, the rule every delayed job in this
 * codebase follows since P47: it carries the instant it was scheduled for, and
 * acts only if the row still says that instant under the parent's lock.
 *
 * ## Why not one job for both players
 *
 * One job per window would have to decide at delivery whom to remind, which is
 * the same re-check — but it could never be *removed* on a commit, because the
 * other player still needs it. Per-seat jobs make "cancelled on commit" a real
 * removal rather than a promise the delivery keeps.
 */

import { Injectable, Logger } from '@nestjs/common';
import { rpsReminderSchedule, type RpsSeat } from '@jeiger/contracts';

import { jobIdFor } from '../../../infra/queue/job-options.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { RpsGameRow } from '../entities/rps-game.entity.js';
import { GameEvents } from '../game.events.js';
import { GameMetrics } from '../game-metrics.js';
import {
  CYCLE_REMINDER_JOB,
  GAME_FORFEIT_QUEUE,
  reminderKey,
  type CycleReminderJob,
} from '../game.jobs.js';
import { RpsGameStore } from '../rps-game.store.js';

/** What `deliver` did, for the processor's log and the tests. */
export type ReminderDelivery = 'sent' | 'skipped_committed' | 'skipped_stale';

const SEATS: readonly RpsSeat[] = ['challenger', 'challengee'];

const STALE = { outcome: 'skipped_stale' } as const;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class RpsReminders {
  private readonly logger = new Logger(RpsReminders.name);

  constructor(
    private readonly store: RpsGameStore,
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
    private readonly events: GameEvents,
    private readonly metrics: GameMetrics,
  ) {}

  /**
   * Enqueue this window's reminders for both seats.
   *
   * Best effort, like `scheduleClose`: a reminder that could not be enqueued
   * costs a nudge, never the match — the close job decides the window either
   * way. Answers how many jobs were enqueued.
   */
  async schedule(input: {
    readonly game: Pick<RpsGameRow, 'id'>;
    readonly cycleNo: number;
    readonly opensAt: Date;
    readonly closesAt: Date;
    readonly now: Date;
  }): Promise<number> {
    try {
      const offsetsMinutes = await this.config.get('rps.reminders', {});
      const slots = rpsReminderSchedule({
        opensAt: input.opensAt,
        closesAt: input.closesAt,
        offsetsMinutes,
        now: input.now,
      });

      let scheduled = 0;
      for (const slot of slots) {
        for (const seat of SEATS) {
          const job: CycleReminderJob = {
            gameId: input.game.id,
            cycleNo: input.cycleNo,
            closesAt: input.closesAt.toISOString(),
            offsetMinutes: slot.offsetMinutes,
            seat,
          };
          // Sequential: at most `rps.reminders.length × 2` round trips, and in
          // order so a failure part-way leaves the earliest reminders standing.
          // oxlint-disable-next-line no-await-in-loop
          await this.queues.add(GAME_FORFEIT_QUEUE, CYCLE_REMINDER_JOB, job, {
            delay: Math.max(0, slot.fireAt.getTime() - input.now.getTime()),
            idempotencyKey: reminderKey(job),
          });
          scheduled += 1;
        }
      }
      this.metrics.reminder('scheduled', scheduled);
      return scheduled;
    } catch (error) {
      this.logger.error(
        `could not schedule reminders for ${input.game.id} cycle ${String(input.cycleNo)}: ${messageOf(error)}`,
      );
      return 0;
    }
  }

  /**
   * Remove one seat's reminders for one window — the player committed.
   *
   * Called **after** the commit's transaction, so a removal never runs for a
   * commit that rolled back. The keys are recomputed from today's
   * `rps.reminders`, across every offset (not only those still ahead), so a job
   * scheduled under different offsets is simply not found — and `deliver`
   * refuses it anyway. Never throws: the commit has already succeeded.
   */
  async cancelFor(input: {
    readonly gameId: string;
    readonly cycleNo: number;
    readonly closesAt: Date;
    readonly seat: RpsSeat;
  }): Promise<number> {
    try {
      const offsets = [...new Set(await this.config.get('rps.reminders', {}))];
      const queue = this.queues.queueFor(GAME_FORFEIT_QUEUE);
      const removed = await Promise.all(
        offsets.map(async (offsetMinutes) =>
          queue.remove(
            jobIdFor(
              reminderKey({
                gameId: input.gameId,
                cycleNo: input.cycleNo,
                closesAt: input.closesAt.toISOString(),
                offsetMinutes,
                seat: input.seat,
              }),
            ),
          ),
        ),
      );
      // `Queue.remove` answers 1 for a removed job and 0 for one that was not
      // there, already ran, or is running (locked).
      const count = removed.reduce((sum, value) => sum + value, 0);
      this.metrics.reminder('cancelled', count);
      return count;
    } catch (error) {
      this.logger.warn(
        `could not cancel reminders for ${input.gameId} cycle ${String(input.cycleNo)} (${input.seat}); ` +
          `delivery will refuse them: ${messageOf(error)}`,
      );
      return 0;
    }
  }

  /**
   * A reminder is due. Send it only if it is still true.
   *
   * Decided under the game row's lock — the lock a commit takes — so a commit
   * and a delivery cannot interleave into "committed, then told to pick". The
   * message itself is enqueued **after** that transaction commits: composing it
   * reads the event's title, and a read inside a transaction that already holds
   * a pooled connection needs a second one (the pool starvation P60's burst run
   * found in `GameService`, ADR-068 §2). A commit landing in the milliseconds
   * between the two still gets its reminder; that is the cost, and it is a
   * nudge, not a decision.
   */
  async deliver(job: CycleReminderJob, now = new Date()): Promise<ReminderDelivery> {
    const decision = await this.store.transaction(async (manager) => {
      const game = await this.store.lockGame(job.gameId, manager);
      if (game === undefined || game.state !== 'InProgress') return STALE;
      if (game.currentCycle !== job.cycleNo) return STALE;

      const cycle = await this.store.cycle(job.gameId, job.cycleNo, manager);
      if (cycle === null || cycle.resolvedAt !== null) return STALE;
      const closesAt = cycle.closesAt.getTime();
      if (closesAt !== new Date(job.closesAt).getTime()) return STALE;
      if (closesAt <= now.getTime()) return STALE;

      const commit = job.seat === 'challenger' ? cycle.p1Commit : cycle.p2Commit;
      if (commit !== null) return { outcome: 'skipped_committed' as const };

      // The truth rather than the offset: a job that ran a minute late says
      // how long is really left.
      const minutesLeft = Math.max(1, Math.ceil((closesAt - now.getTime()) / 60_000));
      return { outcome: 'sent' as const, game, minutesLeft };
    });

    if (decision.outcome === 'sent') {
      await this.events.countdown(decision.game, {
        seat: job.seat,
        cycleNo: job.cycleNo,
        minutesLeft: decision.minutesLeft,
        idempotencyKey: reminderKey(job),
      });
    }

    this.metrics.reminder(decision.outcome);
    return decision.outcome;
  }
}
