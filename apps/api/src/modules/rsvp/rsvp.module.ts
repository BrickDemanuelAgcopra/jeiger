/**
 * `modules/rsvp` — RSVPs (PDD §4 `rsvp`; `RSVP-1`; P48, ADR-056).
 *
 * ## `forRoot({ processors })`
 *
 * Two queues. `reminder` carries the RSVP reminder; `rsvp` (P86a) carries the
 * waitlist's claim windows, the attendance retention sweep and — from P86b —
 * the three ticket jobs (a checkout's settle, an event's payout and the sweep
 * over both), its own queue because a lapsing claim window **moves state**,
 * which is why `costshare` and `dating-match` have theirs. `api-core` enqueues (`processors: false`);
 * `api-worker` drains (`processors: true`), and `BullModule.registerQueue` is
 * what turns each `@Processor()` into a running worker there — without it every
 * job would wait forever and nothing would say so. The `CostShareModule`
 * arrangement, with the `EventJobsScheduler` shape for the retention cron.
 *
 * ## What it reaches for
 *
 * `EVENT_RSVPS` and `EventAttendanceRegistry` (event, P48's additions),
 * `PROFILE_NAMES` and `PROFILE_ATTRIBUTES` (profile; the second is P48's),
 * `ProfileStatRegistry`, `EntitlementResolver`, `ConfigStore`, `AuditService`,
 * `NotificationsService`, `QueueService`, `EventBusPublisher`,
 * `DataRightsRegistry` — and, from P86b, `LEDGER`, `STRIPE_GATEWAY`,
 * `PAYOUT_ACCOUNTS` (commerce), `FEE_ENGINE` (monetization) and `RESTRICTIONS`
 * (trust). Every one an exported service, port or registry of a `@Global()`
 * module, so this module imports nothing but its own tables.
 *
 * ## Composition roots
 *
 * `app.module.ts` for the routes and the `event.updated`/`event.cancelled`
 * consumer; `api-worker.module.ts` for the processor and because
 * `RsvpDataRightsContributor` must exist where the erasure job runs.
 */

import { BullModule } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';

import { AttendeeInsightsService } from './attendees/attendee-insights.service.js';
import { AttendeeListService } from './attendees/attendee-list.service.js';
import {
  RsvpAttendanceContributor,
  RsvpAttendedStatContributor,
  RsvpDataRightsContributor,
  RsvpGroupSignalContributor,
  RsvpProfileStatContributor,
} from './contributors/rsvp-registrations.js';
import { RsvpInviteeSource } from './contributors/rsvp-invitee.source.js';
import { EventBroadcastAudience } from './contributors/event-broadcast-audience.js';
import { RsvpSegmentRules } from './contributors/rsvp-segment-rules.js';
import { AttendanceService } from './attendance/attendance.service.js';
import { CheckInRow, RsvpRow, RsvpSettingsRow, WaitlistEntryRow } from './entities/rsvp.entity.js';
import { RsvpEventChangeListener } from './notifications/event-change.listener.js';
import { RsvpNotifier } from './notifications/rsvp-notifier.service.js';
import { RsvpReminderProcessor } from './reminders/rsvp-reminder.processor.js';
import { RSVP_REMINDER_QUEUE, RsvpReminders } from './reminders/rsvp-reminders.service.js';
import { RsvpService } from './responding/rsvp.service.js';
import { AdminRsvpsController } from './admin-rsvps.controller.js';
import {
  AdminAttendanceController,
  AdminWaitlistsController,
} from './admin-waitlists.controller.js';
import { AttendeesController, RsvpController, RsvpSettingsController } from './rsvp.controller.js';
import { RsvpQueueProcessor } from './rsvp.processor.js';
import {
  EventAttendanceController,
  EventCheckInsController,
  EventWaitlistController,
  MeAttendanceController,
} from './waitlist.controller.js';
import {
  ATTENDANCE_RETENTION_JOB,
  RSVP_QUEUE,
  WaitlistTimers,
} from './waitlist/waitlist-timers.service.js';
import { WaitlistPromotion } from './waitlist/waitlist-promotion.service.js';
import { EventWaitlistService } from './waitlist/waitlist.service.js';
import { AdminTicketsController } from './admin-tickets.controller.js';
import {
  EventTicketCatalogueController,
  EventTicketsController,
  MeTicketsController,
} from './tickets.controller.js';
import { TicketCatalogueService } from './tickets/ticket-catalogue.service.js';
import { TicketCheckoutService } from './tickets/ticket-checkout.service.js';
import { TicketDataRightsContributor } from './tickets/ticket-data-rights.contributor.js';
import { TicketOrderService } from './tickets/ticket-order.service.js';
import { TicketCancelListener } from './tickets/ticket-cancel.listener.js';
import { TicketPaymentListener } from './tickets/ticket-payment.listener.js';
import { TicketPayoutService } from './tickets/ticket-payout.service.js';
import { TicketTimers } from './tickets/ticket-timers.service.js';
import { TicketViewsService } from './tickets/ticket-views.service.js';
import { TicketStore } from './tickets/ticket.store.js';
import { TICKET_ENTITIES } from './tickets/ticket.entity.js';
import { TICKET_SWEEP_JOB } from './tickets/ticket-timers.service.js';
import { AdminDuesController } from './admin-dues.controller.js';
import {
  GroupDuesController,
  GroupDuesManageController,
  MeDuesController,
} from './dues.controller.js';
import { DuesCycleService } from './dues/dues-cycle.service.js';
import { DuesDataRightsContributor } from './dues/dues-data-rights.contributor.js';
import { DUES_ENTITIES } from './dues/dues.entity.js';
import { DuesMembershipListener, DuesPaymentListener } from './dues/dues-listeners.js';
import { DuesMemberService } from './dues/dues-member.service.js';
import { DuesNotifier } from './dues/dues-notifier.service.js';
import { DuesOrganizerService } from './dues/dues-organizer.service.js';
import { DuesPayoutService } from './dues/dues-payout.service.js';
import { DuesStore } from './dues/dues.store.js';
import { DUES_SWEEP_JOB, DuesTimers } from './dues/dues-timers.service.js';
import { AdminDonationsController } from './admin-donations.controller.js';
import {
  EventFundraisingController,
  EventFundraisingManageController,
  MeDonationsController,
} from './fundraising.controller.js';
import { DonationSettlementService } from './fundraising/donation-settlement.service.js';
import { FundraisingCampaignService } from './fundraising/fundraising-campaign.service.js';
import { FundraisingDataRightsContributor } from './fundraising/fundraising-data-rights.contributor.js';
import { FundraisingDonorService } from './fundraising/fundraising-donor.service.js';
import { FUNDRAISING_ENTITIES } from './fundraising/fundraising.entity.js';
import {
  DonationPaymentListener,
  FundraisingEventListener,
} from './fundraising/fundraising-listeners.js';
import { FundraisingNotifier } from './fundraising/fundraising-notifier.service.js';
import { FundraisingPayoutService } from './fundraising/fundraising-payout.service.js';
import { FundraisingStore } from './fundraising/fundraising.store.js';
import {
  FUNDRAISING_SWEEP_JOB,
  FundraisingTimers,
} from './fundraising/fundraising-timers.service.js';
import { RsvpAnalyticsSource } from './analytics/rsvp-analytics.source.js';

/** The `rsvp` queue's two schedules, registered the `EventJobsScheduler` way. */
export const ATTENDANCE_RETENTION_SCHEDULER_ID = 'rsvp-attendance-retention:v1';
/** P100d · registration answer retention (`AnswerRetention`). */
export const ANSWER_RETENTION_SCHEDULER_ID = 'rsvp-answer-retention:v1';
/**
 * P86b's ticket sweep. `ticket.sweep_cron` was catalogued and never scheduled,
 * so `ticket-sweep` ran only when a sweep re-enqueued itself — which nothing
 * starts (found at P103a).
 */
export const TICKET_SWEEP_SCHEDULER_ID = 'rsvp-ticket-sweep:v1';
/** P103a · `RSVP-5`: the dues sweep, which is the guarantee behind every dues job. */
export const DUES_SWEEP_SCHEDULER_ID = 'rsvp-dues-sweep:v1';
/** P103b · `RSVP-5`: the fundraising sweep, the guarantee behind every fundraising job. */
export const FUNDRAISING_SWEEP_SCHEDULER_ID = 'rsvp-fundraising-sweep:v1';

/**
 * Registers the retention sweep at boot: an upsert under a stable id is one
 * schedule however many workers start, and **a failure to register does not
 * stop boot** — it is logged and the next restart tries again.
 */
@Injectable()
export class RsvpJobsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(RsvpJobsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.schedule(
      ATTENDANCE_RETENTION_SCHEDULER_ID,
      'rsvp.attendance_retention_cron',
      ATTENDANCE_RETENTION_JOB,
      'check-in retention',
    );
    await this.schedule(
      ANSWER_RETENTION_SCHEDULER_ID,
      'rsvp.answer_retention_cron',
      ANSWER_RETENTION_JOB,
      'answer retention',
    );
    await this.schedule(
      TICKET_SWEEP_SCHEDULER_ID,
      'ticket.sweep_cron',
      TICKET_SWEEP_JOB,
      'ticket sweep',
    );
    await this.schedule(DUES_SWEEP_SCHEDULER_ID, 'dues.sweep_cron', DUES_SWEEP_JOB, 'dues sweep');
    await this.schedule(
      FUNDRAISING_SWEEP_SCHEDULER_ID,
      'fundraising.sweep_cron',
      FUNDRAISING_SWEEP_JOB,
      'fundraising sweep',
    );
  }

  private async schedule(
    schedulerId: string,
    cronKey:
      | 'rsvp.attendance_retention_cron'
      | 'rsvp.answer_retention_cron'
      | 'ticket.sweep_cron'
      | 'dues.sweep_cron'
      | 'fundraising.sweep_cron',
    jobName: string,
    what: string,
  ): Promise<void> {
    try {
      const cron = await this.config.get(cronKey);
      await this.queues
        .queueFor(RSVP_QUEUE)
        .upsertJobScheduler(schedulerId, { pattern: cron, tz: 'UTC' }, { name: jobName });
      this.logger.log(`${what} scheduled "${cron}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register the ${what} schedule; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

import { AnswerRetention, ANSWER_RETENTION_JOB } from './forms/answer-retention.service.js';
import { AnswersExportService } from './forms/answers-export.service.js';
import { RegistrationFormPolicy } from './forms/registration-form-policy.service.js';
import { RsvpEvents } from './rsvp.events.js';
import { RsvpStore } from './rsvp.store.js';
import { RsvpSeriesSettingsListener } from './settings/series-settings.listener.js';
import { RsvpSettingsService } from './settings/rsvp-settings.service.js';
import { MeetupGuestRow } from './meetup/meetup-guest.entity.js';
import { MeetupCheckInService } from './meetup/meetup-check-in.service.js';
import { MeetupGuestService } from './meetup/meetup-guest.service.js';
import { MeetupGuestStore } from './meetup/meetup-guest.store.js';
import { MeetupGuestsController } from './meetup/meetup-guests.controller.js';
import { MeetupInvitationService } from './meetup/meetup-invitation.service.js';
import { MeetupBroadcastAudience } from './meetup/meetup-broadcast-audience.js';
import { MeetupMediaGateContributor } from './meetup/meetup-media.gate.js';
import { MeetupReminderListener } from './meetup/meetup-reminder.listener.js';
import { MeetupReminders } from './meetup/meetup-reminders.service.js';
import { MeetupInvitationsController } from './meetup/meetup-invitations.controller.js';
import { MeetupAddressGate } from './meetup/meetup-address.gate.js';
import { MeetupGuestListSource } from './meetup/meetup-guest-list.source.js';
import { MeetupGuestRetention } from './meetup/meetup-guest-retention.service.js';

export interface RsvpModuleOptions {
  /** Whether this process drains the `reminder` queue. `true` only in `api-worker`. */
  readonly processors: boolean;
}

@Module({})
export class RsvpModule {
  static forRoot(options: RsvpModuleOptions): DynamicModule {
    return {
      module: RsvpModule,
      imports: [
        TypeOrmModule.forFeature([
          RsvpSettingsRow,
          RsvpRow,
          // TASK-173 · `RSVP-6`–`RSVP-9`.
          MeetupGuestRow,
          WaitlistEntryRow,
          CheckInRow,
          ...TICKET_ENTITIES,
          ...DUES_ENTITIES,
          ...FUNDRAISING_ENTITIES,
        ]),
        ...(options.processors
          ? [
              BullModule.registerQueue({ name: RSVP_REMINDER_QUEUE }),
              BullModule.registerQueue({ name: RSVP_QUEUE }),
            ]
          : []),
      ],
      controllers: [
        RsvpSettingsController,
        RsvpController,
        // TASK-173 · `RSVP-6`–`RSVP-9`: a Meetup's guests, its own segment under `/events/:eventId`.
        MeetupGuestsController,
        // TASK-174 · `NOT-3`: inviting guests by email, under the same segment.
        MeetupInvitationsController,
        AttendeesController,
        // P86a · `RSVP-2`, `RSVP-3`.
        EventWaitlistController,
        EventCheckInsController,
        EventAttendanceController,
        MeAttendanceController,
        // P55 · §40's RSVPs & Attendance ▸ RSVPs.
        AdminRsvpsController,
        // P86a · §40's ▸ Waitlists, ▸ QR Check-ins and ▸ No-shows.
        AdminWaitlistsController,
        AdminAttendanceController,
        // P86b · `RSVP-4`: the buyer, the organizer's catalogue and the wallet.
        EventTicketsController,
        EventTicketCatalogueController,
        MeTicketsController,
        // P86b · §40's ▸ Tickets.
        AdminTicketsController,
        // P103a · `RSVP-5`: the member, the organizer and §40's Money ▸ Tickets/Dues/Donations.
        GroupDuesController,
        GroupDuesManageController,
        MeDuesController,
        AdminDuesController,
        // P103b · `RSVP-5`: the donor, the organizer and §40's donations half.
        EventFundraisingController,
        EventFundraisingManageController,
        MeDonationsController,
        AdminDonationsController,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        RsvpAnalyticsSource,
        RsvpStore,
        RsvpEvents,
        // TASK-173.
        MeetupGuestStore,
        MeetupGuestService,
        // TASK-223 · `RSVP-3`: the door for a Meetup's guests (q1343).
        MeetupCheckInService,
        MeetupInvitationService,
        // TASK-174 · `NOT-4`: a Meetup's reminders, scheduled on publish and change.
        MeetupReminders,
        MeetupReminderListener,
        // TASK-174 · `NOT-4`: a Meetup's guests as broadcast audiences.
        MeetupBroadcastAudience,
        // TASK-175 · `EVT-16`: who adds photos to a Meetup's album.
        MeetupMediaGateContributor,
        MeetupAddressGate,
        // TASK-258b: a private Meetup opens to the guests on its list.
        MeetupGuestListSource,
        MeetupGuestRetention,
        RsvpNotifier,
        RsvpReminders,
        RsvpSettingsService,
        RsvpService,
        AttendeeListService,
        AttendeeInsightsService,
        RsvpEventChangeListener,
        // P49 · a repeating event's new occurrence opens for RSVPs as its source did.
        RsvpSeriesSettingsListener,
        // Registrations into other modules' registries. Injected by nothing.
        RsvpDataRightsContributor,
        RsvpProfileStatContributor,
        // P86a · `RSVP-3`: `events_attended`, beside P48's `rsvp_count`.
        RsvpAttendedStatContributor,
        RsvpAttendanceContributor,
        // TASK-170 · `EVT-11`: Yes answers on the organizer's events, for the invitee picker.
        RsvpInviteeSource,
        // P50 · a group's attendance for its statistics.
        RsvpGroupSignalContributor,
        // P86a · `RSVP-2`, `RSVP-3`.
        WaitlistTimers,
        WaitlistPromotion,
        EventWaitlistService,
        AttendanceService,
        // P86b · `RSVP-4`.
        TicketStore,
        TicketTimers,
        TicketCatalogueService,
        TicketOrderService,
        TicketPayoutService,
        TicketCheckoutService,
        TicketViewsService,
        /*
         * The `ticket.payment.updated` consumer, and the one registration whose
         * rule is the opposite of `RsvpDataRightsContributor`'s: a ticket order
         * is a financial record, so erasure **detaches** it rather than
         * deleting it.
         */
        TicketPaymentListener,
        // TASK-264: a cancelled paid Meetup refunds its buyers.
        TicketCancelListener,
        TicketDataRightsContributor,
        // P103a · `RSVP-5`: membership dues. The two listeners consume
        // `dues.payment.updated` and `group.updated`; the contributor detaches.
        DuesStore,
        DuesTimers,
        DuesNotifier,
        DuesPayoutService,
        DuesCycleService,
        DuesMemberService,
        DuesOrganizerService,
        DuesPaymentListener,
        DuesMembershipListener,
        DuesDataRightsContributor,
        // P103b · `RSVP-5`: fundraising. The listeners consume
        // `donation.payment.updated` and `event.cancelled`; the contributor detaches.
        FundraisingStore,
        FundraisingTimers,
        FundraisingNotifier,
        DonationSettlementService,
        FundraisingPayoutService,
        FundraisingCampaignService,
        FundraisingDonorService,
        DonationPaymentListener,
        FundraisingEventListener,
        FundraisingDataRightsContributor,
        // P88a · `NOT-1`: the `event` audience of organizer broadcasts.
        EventBroadcastAudience,
        // P100e · `NET-1`: a saved segment's `attended` and `rsvp_status` rules.
        RsvpSegmentRules,
        // P100d · `NET-1`: the registration form builder's rules and the answers export.
        RegistrationFormPolicy,
        AnswersExportService,
        ...(options.processors
          ? [RsvpReminderProcessor, RsvpQueueProcessor, RsvpJobsScheduler, AnswerRetention]
          : []),
      ],
    };
  }
}
