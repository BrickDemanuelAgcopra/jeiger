/**
 * Registers the periodic outage sweep (PDD §9.2).
 *
 * `closeCycle` already checks the heartbeat before forfeiting, which covers
 * every game whose window is closing. This covers the other case: a game whose
 * deadline is still twenty-five minutes away while the game server has been
 * down for an hour. Without it that event waits out the full cycle before
 * anything notices, and PDD §9.2's promise is that confirmation *never* blocks
 * on the game.
 *
 * A BullMQ **job scheduler** rather than `setInterval`, for the three reasons
 * `QuotaScheduler` gives: one run per schedule whatever the replica count, it
 * survives a restart, and an upsert means a schedule registered twice is still
 * one schedule.
 *
 * **Only the worker registers it**, and **a failure to register does not stop
 * boot** — the same two rules. The cost of a missed registration here is
 * bounded: `closeCycle` still falls a game back at its deadline, so the sweep
 * is what makes that sooner rather than what makes it happen.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { GAME_FORFEIT_QUEUE, OUTAGE_SWEEP_JOB } from '../game.jobs.js';

/** Stable and versioned: changing the interval updates the schedule in place. */
const SCHEDULER_ID = 'rps-outage-sweep-v1';

@Injectable()
export class OutageSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(OutageSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      /*
       * A quarter of the grace, so an outage is noticed well inside it rather
       * than up to a whole grace late. Derived from the config row rather than
       * being a second number an operator would have to keep in step with it.
       */
      const graceMinutes = await this.config.get('rps.outage_grace_minutes', {});
      const everyMs = Math.max(60_000, Math.floor((graceMinutes * 60_000) / 4));

      await this.queues
        .queueFor(GAME_FORFEIT_QUEUE)
        .upsertJobScheduler(SCHEDULER_ID, { every: everyMs }, { name: OUTAGE_SWEEP_JOB });

      this.logger.log(
        `rps outage sweep scheduled every ${String(Math.round(everyMs / 60_000))} minute(s)`,
      );
    } catch (error) {
      this.logger.error(
        `could not register the rps outage sweep: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
