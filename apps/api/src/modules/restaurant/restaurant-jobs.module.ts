/**
 * The `restaurant` worker (P81 · `RST-1`): reservation reminders, a notified
 * waitlist party's claim window, and the hold sweep — and, since P85d
 * (`REV-3`), sending a completed visit's guest experience survey and labelling
 * the answer somebody wrote.
 *
 * Imported by `api-worker.module.ts` alone — the `EventJobsModule`
 * arrangement: `RestaurantModule` is in every process that serves or erases,
 * and the processor must not be. `BullModule.registerQueue` here is what makes
 * `@Processor()` an actual BullMQ worker; without it every reminder waits
 * forever and nothing says so (CLAUDE.md, Notifications).
 *
 * A job name this worker does not know is a **failure**, not a silent success
 * (the P48 rule). The sweep is registered as a job scheduler at boot; a
 * failure to register it is logged and never fatal — a lapsed hold holds
 * nothing whether or not the sweep runs.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  RESERVATION_REMINDER_JOB,
  RESTAURANT_QUEUE,
  RESTAURANT_SWEEP_JOB,
  RESTAURANT_SWEEP_SCHEDULER_ID,
  SURVEY_ANALYSE_JOB,
  SURVEY_SEND_JOB,
  VENUE_WAITLIST_OFFER_JOB,
  VENUE_WAITLIST_PASS_JOB,
  WAITLIST_CLAIM_JOB,
  type ReservationReminderJob,
  type SurveyAnalyseJob,
  type SurveySendJob,
  type VenueWaitlistOfferJob,
  type VenueWaitlistPassJob,
  type WaitlistClaimJob,
} from './restaurant.jobs.js';
import { ReservationService } from './reservations/reservation.service.js';
import { GuestManagerSettingsService } from './guest-manager/guest-manager-settings.service.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueLeagueService } from './venue-league.service.js';
import { VenueWaitlistService } from './venue-waitlist.service.js';
import { SurveyService } from './surveys/survey.service.js';
import { WaitlistService } from './waitlist/waitlist.service.js';

/** Holds one sweep settles before it stops; the next run takes the rest. */
const SWEEP_BATCH = 500;

type RestaurantJob =
  | ReservationReminderJob
  | WaitlistClaimJob
  | SurveySendJob
  | SurveyAnalyseJob
  | VenueWaitlistPassJob
  | VenueWaitlistOfferJob
  | undefined;

@Injectable()
@Processor(RESTAURANT_QUEUE)
export class RestaurantProcessor extends JeigerWorkerHost<RestaurantJob> {
  protected readonly queue = RESTAURANT_QUEUE;
  private readonly log = new Logger(RestaurantProcessor.name);

  constructor(
    queues: QueueService,
    private readonly reservations: ReservationService,
    private readonly waitlist: WaitlistService,
    private readonly surveys: SurveyService,
    private readonly guestManager: GuestManagerSettingsService,
    /** TASK-241d: court payments, settled and paid out by the same run. */
    @Optional() private readonly venuePayments?: VenueBookingPaymentService,
    /** TASK-243m: league weeks, booked and charged by the same run. */
    @Optional() private readonly leagues?: VenueLeagueService,
    /** TASK-243n: the lane waitlist, passed by its jobs and the same run. */
    @Optional() private readonly venueWaitlist?: VenueWaitlistService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<RestaurantJob>): Promise<void> {
    if (job.name === RESERVATION_REMINDER_JOB && job.data !== undefined) {
      const outcome = await this.reservations.deliverReminder(job.data as ReservationReminderJob);
      this.log.debug(`reminder ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === WAITLIST_CLAIM_JOB && job.data !== undefined) {
      const outcome = await this.waitlist.expireClaim(job.data as WaitlistClaimJob);
      this.log.debug(`claim window ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === SURVEY_SEND_JOB && job.data !== undefined) {
      const outcome = await this.surveys.send(job.data as SurveySendJob);
      this.log.debug(`guest survey ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === SURVEY_ANALYSE_JOB && job.data !== undefined) {
      const outcome = await this.surveys.analyse(job.data as SurveyAnalyseJob);
      this.log.debug(`guest survey analysis ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === VENUE_WAITLIST_PASS_JOB && job.data !== undefined) {
      const { businessId } = job.data as VenueWaitlistPassJob;
      const outcome = await this.venueWaitlist?.pass(businessId);
      this.log.debug(
        `venue waitlist pass ${job.id ?? '?'}: ${outcome?.offered.length ?? 0} offer(s) made`,
      );
      return;
    }
    if (job.name === VENUE_WAITLIST_OFFER_JOB && job.data !== undefined) {
      const outcome = await this.venueWaitlist?.expireOffer(job.data as VenueWaitlistOfferJob);
      this.log.debug(`venue waitlist offer ${job.id ?? '?'}: ${outcome ?? 'no waitlist'}`);
      return;
    }
    if (job.name === RESTAURANT_SWEEP_JOB) {
      const now = new Date();
      const expired = await this.reservations.expireLapsedHolds(now, SWEEP_BATCH);
      // The same run settles lapsed survey links: both are bookkeeping and
      // neither is the correctness path, so a second schedule would buy nothing.
      const surveys = await this.surveys.expireLapsedSurveys(now, SWEEP_BATCH);
      // P97b · `RST-2`: a Guest Manager that turned auto-remove on. Unlike the
      // two above this one moves a booking, so it runs through the host's own
      // no-show path, one short transaction per booking.
      const noShows = await this.guestManager.autoRemoveNoShows(now, SWEEP_BATCH);
      const courts = (await this.venuePayments?.sweep(now, SWEEP_BATCH)) ?? 0;
      // After the court payments: a league week paid by a webhook is settled first.
      const leagueWeeks = (await this.leagues?.sweep(now, SWEEP_BATCH)) ?? 0;
      // TASK-243n: every venue with a line, so a lost offer or pass job costs minutes.
      const waitlistOffers = (await this.venueWaitlist?.sweep(now, SWEEP_BATCH)) ?? 0;
      this.log.log(
        `restaurant sweep: ${expired} lapsed hold(s) and ${surveys} lapsed survey link(s) marked ` +
          `expired, ${noShows} no-show(s) auto-removed, ${courts} court payment(s) moved, ` +
          `${leagueWeeks} league week(s) booked or charged, ${waitlistOffers} waitlist offer(s) made`,
      );
      return;
    }
    throw new Error(`${RESTAURANT_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/** Upserts the sweep's schedule at boot (the `GiftSweepScheduler` rule). */
@Injectable()
export class RestaurantSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(RestaurantSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('reservation.sweep_cron');
      await this.queues
        .queueFor(RESTAURANT_QUEUE)
        .upsertJobScheduler(
          RESTAURANT_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: RESTAURANT_SWEEP_JOB },
        );
      this.logger.log(`reservation hold sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the reservation hold sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: RESTAURANT_QUEUE })],
  providers: [RestaurantProcessor, RestaurantSweepScheduler],
})
export class RestaurantJobsModule {}
