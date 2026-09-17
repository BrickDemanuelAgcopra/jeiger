/**
 * The `game-forfeit` queue's worker — PDD §9.2's "a BullMQ delayed job fires at
 * `closes_at` to resolve forfeits even if no client is connected" (`RPS-3`).
 *
 * Registered only in `api-worker` (`GameModule.forRoot({ processors: true })`),
 * the `InviteExpiryProcessor` arrangement: `api-core` schedules the job when the
 * cycle opens and returns.
 *
 * **It re-checks before acting.** Up to thirty minutes pass between scheduling
 * and running, and in that time the cycle may have resolved early because both
 * players revealed, or been superseded. `GameService.closeCycle` compares the
 * `closesAt` this job carries against the row under the game's lock and does
 * nothing unless they match and the deadline really has passed. What *does*
 * fail — and is retried, then dead-lettered — is a close that could not be
 * attempted at all.
 *
 * The outage sweep shares the queue rather than taking one of its own: both
 * jobs move a game's state, both are rare, and neither can hold the other up.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { GameService } from './game.service.js';
import {
  CYCLE_CLOSE_JOB,
  GAME_FORFEIT_QUEUE,
  OUTAGE_SWEEP_JOB,
  type CycleCloseJob,
} from './game.jobs.js';

@Injectable()
@Processor(GAME_FORFEIT_QUEUE)
export class GameForfeitProcessor extends JeigerWorkerHost<CycleCloseJob | undefined> {
  protected readonly queue = GAME_FORFEIT_QUEUE;
  private readonly log = new Logger(GameForfeitProcessor.name);

  constructor(
    queues: QueueService,
    private readonly games: GameService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<CycleCloseJob | undefined>): Promise<void> {
    if (job.name === CYCLE_CLOSE_JOB && job.data !== undefined) {
      await this.games.closeCycle(job.data);
      return;
    }

    if (job.name === OUTAGE_SWEEP_JOB) {
      const fellBack = await this.games.sweepOutages();
      if (fellBack > 0) this.log.warn(`outage sweep fell back ${String(fellBack)} game(s)`);
      return;
    }

    /*
     * A job name this worker does not know is a FAILURE, not a silent success
     * — the rule P48 established for a shared queue. Completing it would drop
     * work whose producer believes it was done.
     */
    throw new Error(`${GAME_FORFEIT_QUEUE} received an unknown job name: ${job.name}`);
  }
}
