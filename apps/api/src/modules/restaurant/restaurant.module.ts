/**
 * `modules/restaurant` — opened by P44 with `RST-4`'s venue event bookings
 * (PDD §4 `restaurant`: "Reservations, waitlist, Guest Manager, kiosk, menus,
 * **venue bookings**"; §8.5).
 *
 * P81 builds the rest of the Restaurant Suite here. P44 takes only the slice
 * the event engine needs now: `venue_bookings`, its inbox routing and its
 * capacity rule, and `venue_theme_notices`. ADR-052 records why the bookings
 * are this module's and not `event`'s — PDD §4 names them here, and a venue's
 * booking book is the thing the Restaurant Suite later maps to tables and rooms.
 *
 * ## `@Global()`, for one export
 *
 * `VENUE_OCCUPANCY`, asked by `modules/business`' venue search for the
 * availability hint. The `RESTRICTIONS` shape: the module with the policy
 * defines the port, the module with the rows answers it, and neither imports
 * the other.
 *
 * ## What it reaches for
 *
 * `EVENT_BOOKINGS` (`@Global()` `EventModule`), `BUSINESS_THREADS`
 * (`@Global()` `SocialModule`), `VenueService` and `ProductService`
 * (`@Global()` `BusinessModule`), `NotificationsService`, `ConfigStore`,
 * `EventBusPublisher`, `DataRightsRegistry`. Every one an exported port or
 * service; nothing here reads `events`, `conversations`, `businesses` or
 * `products`.
 *
 * ## Composition roots
 *
 * `app.module.ts` for the routes and the trigger listener; `api-worker.module.ts`
 * because the data-rights contributor must exist where the erasure job runs.
 * Not the indexer: nothing here is indexed, and without this module the venue
 * search there has no occupancy to read, which the port's `@Optional()` makes a
 * "remaining capacity unknown" rather than a boot failure.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { VENUE_OCCUPANCY } from '../business/venue/venue-occupancy.port.js';
import { VenueBookingRow, VenueThemeNoticeRow } from './entities/venue-booking.entity.js';
import { EventVenueBookingController } from './event-venue-booking.controller.js';
import { RestaurantDataRightsContributor } from './restaurant-data-rights.contributor.js';
import { ThemeNoticeService } from './theme-notice.service.js';
import { VenueBookingTriggerListener } from './venue-booking-trigger.listener.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingService } from './venue-booking.service.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { AdminVenueBookingsController } from './admin-venue-bookings.controller.js';
import { VenueBookingsController } from './venue-bookings.controller.js';
import { VenueOccupancyProvider } from './venue-occupancy.provider.js';
import { VENUE_BOOKING_FACTS } from './venue-booking-facts.port.js';
import { VenueBookingFactsProvider } from './venue-booking-facts.provider.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([VenueBookingRow, VenueThemeNoticeRow])],
  // P55 · §40's Events ▸ Venue Bookings, platform-wide.
  controllers: [VenueBookingsController, EventVenueBookingController, AdminVenueBookingsController],
  providers: [
    VenueBookingStore,
    VenueBookingEvents,
    ThemeNoticeService,
    VenueBookingService,
    VenueBookingTriggerListener,
    VenueOccupancyProvider,
    { provide: VENUE_OCCUPANCY, useExisting: VenueOccupancyProvider },
    // P77 · `CS-8`: whether the venue accepted, for the settlement's payout and deposit.
    VenueBookingFactsProvider,
    { provide: VENUE_BOOKING_FACTS, useExisting: VenueBookingFactsProvider },
    // Registered into `DataRightsRegistry` in its own `onModuleInit`. Injected by nothing.
    RestaurantDataRightsContributor,
  ],
  exports: [VENUE_OCCUPANCY, VENUE_BOOKING_FACTS],
})
export class RestaurantModule {}
