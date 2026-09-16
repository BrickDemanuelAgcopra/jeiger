/**
 * `modules/rsvp` — RSVPs (PDD §4 `rsvp`; `RSVP-1`; P48, ADR-056).
 *
 * ## `forRoot({ processors })`
 *
 * One queue, `reminder`, whose only job so far is the RSVP reminder. `api-core`
 * enqueues (`processors: false`); `api-worker` drains (`processors: true`), and
 * `BullModule.registerQueue` is what turns the `@Processor()` into a running
 * worker there — without it every reminder would wait forever and nothing would
 * say so. The `CostShareModule` arrangement.
 *
 * ## What it reaches for
 *
 * `EVENT_RSVPS` and `EventAttendanceRegistry` (event, P48's additions),
 * `PROFILE_NAMES` and `PROFILE_ATTRIBUTES` (profile; the second is P48's),
 * `ProfileStatRegistry`, `EntitlementResolver`, `ConfigStore`, `AuditService`,
 * `NotificationsService`, `QueueService`, `EventBusPublisher` and
 * `DataRightsRegistry`. Every one an exported service, port or registry of a
 * `@Global()` module, so this module imports nothing but its own tables.
 *
 * ## Composition roots
 *
 * `app.module.ts` for the routes and the `event.updated`/`event.cancelled`
 * consumer; `api-worker.module.ts` for the processor and because
 * `RsvpDataRightsContributor` must exist where the erasure job runs.
 */

import { BullModule } from '@nestjs/bullmq';
import { Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AttendeeInsightsService } from './attendees/attendee-insights.service.js';
import { AttendeeListService } from './attendees/attendee-list.service.js';
import {
  RsvpAttendanceContributor,
  RsvpDataRightsContributor,
  RsvpGroupSignalContributor,
  RsvpProfileStatContributor,
} from './contributors/rsvp-registrations.js';
import { RsvpRow, RsvpSettingsRow } from './entities/rsvp.entity.js';
import { RsvpEventChangeListener } from './notifications/event-change.listener.js';
import { RsvpNotifier } from './notifications/rsvp-notifier.service.js';
import { RsvpReminderProcessor } from './reminders/rsvp-reminder.processor.js';
import { RSVP_REMINDER_QUEUE, RsvpReminders } from './reminders/rsvp-reminders.service.js';
import { RsvpService } from './responding/rsvp.service.js';
import { AdminRsvpsController } from './admin-rsvps.controller.js';
import { AttendeesController, RsvpController, RsvpSettingsController } from './rsvp.controller.js';
import { RsvpEvents } from './rsvp.events.js';
import { RsvpStore } from './rsvp.store.js';
import { RsvpSeriesSettingsListener } from './settings/series-settings.listener.js';
import { RsvpSettingsService } from './settings/rsvp-settings.service.js';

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
        TypeOrmModule.forFeature([RsvpSettingsRow, RsvpRow]),
        ...(options.processors ? [BullModule.registerQueue({ name: RSVP_REMINDER_QUEUE })] : []),
      ],
      controllers: [
        RsvpSettingsController,
        RsvpController,
        AttendeesController,
        // P55 · §40's RSVPs & Attendance ▸ RSVPs.
        AdminRsvpsController,
      ],
      providers: [
        RsvpStore,
        RsvpEvents,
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
        RsvpAttendanceContributor,
        // P50 · a group's attendance for its statistics.
        RsvpGroupSignalContributor,
        ...(options.processors ? [RsvpReminderProcessor] : []),
      ],
    };
  }
}
