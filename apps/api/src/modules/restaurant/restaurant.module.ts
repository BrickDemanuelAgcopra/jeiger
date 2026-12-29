/**
 * `modules/restaurant` — opened by P44 with `RST-4`'s venue event bookings
 * (PDD §4 `restaurant`: "Reservations, waitlist, Guest Manager, kiosk, menus,
 * **venue bookings**"; §8.5).
 *
 * P85d adds the guest experience survey (`REV-3`; ADR-102): two more tables,
 * a store and a service of their own, the guest's public link and the venue's
 * dashboard read. Its sending and analysis jobs run on the `restaurant` queue.
 *
 * P81 adds reservations, the remote waitlist and kiosk basics (`RST-1`;
 * ADR-089): seven tables of its own, the guest's, the dashboard's, the kiosk's
 * and the Super Admin's routes, and the `restaurant` queue — whose worker,
 * `RestaurantJobsModule`, is imported by `api-worker` alone. A reservation and
 * a venue booking draw on one room under one lock, which is why both live here.
 *
 * P44 took only the slice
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
 * `ReservationService`, `WaitlistService` and `SurveyService` are exported for
 * one importer, `RestaurantJobsModule` (the `DatingModule`/`MatchService`
 * arrangement); no other module injects them.
 *
 * ## What it reaches for
 *
 * `EVENT_BOOKINGS` (`@Global()` `EventModule`), `BUSINESS_THREADS`
 * (`@Global()` `SocialModule`), `VenueService` and `ProductService`
 * (`@Global()` `BusinessModule`), `NotificationsService`, `ConfigStore`,
 * `EventBusPublisher`, `DataRightsRegistry`; since P81 also `SERVICE_PROVIDERS`
 * (business), `CARD_HOLDS` (commerce), `CONTACT_VAULT` (identity), `AI_ENGINE`,
 * `EntitlementResolver`, `FlagsService` and `QueueService`. Every one an exported port or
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

import { AdminRestaurantController } from './admin-restaurant.controller.js';
import {
  BusinessKiosksController,
  BusinessReservationsController,
  BusinessWaitlistController,
} from './business-reservations.controller.js';
import { RESTAURANT_SUITE_ENTITIES } from './entities/restaurant.entities.js';
import { KioskController } from './kiosk/kiosk.controller.js';
import { KioskGuard } from './kiosk/kiosk.guard.js';
import { KioskService } from './kiosk/kiosk.service.js';
import {
  MeReservationsController,
  MeWaitlistController,
  WaitlistStatusController,
} from './me-restaurant.controller.js';
import { RestaurantAnnouncer } from './restaurant.announcer.js';
import { RestaurantCapabilities } from './restaurant-capabilities.service.js';
import { RestaurantStore } from './restaurant.store.js';
import { RestaurantTimers } from './restaurant-timers.service.js';
import { RestaurantsController } from './restaurants.controller.js';
import { ReservationAvailabilityService } from './reservations/reservation-availability.service.js';
import { ReservationInventoryService } from './reservations/reservation-inventory.service.js';
import { ReservationPartnerRegistry } from './reservations/reservation-partners.js';
import { ReservationSettingsService } from './reservations/reservation-settings.service.js';
import { BusinessReservationFeesController } from './business-reservation-fees.controller.js';
import { ReservationFeeService } from './reservation-fees/reservation-fee.service.js';
import { ReservationFeeStore } from './reservation-fees/reservation-fee.store.js';
import { ReservationService } from './reservations/reservation.service.js';
import { SurveyAnalyser } from './surveys/survey-analyser.service.js';
import { SurveyStore } from './surveys/survey.store.js';
import { SurveyService } from './surveys/survey.service.js';
import {
  BusinessSurveysController,
  OrganizationSurveysController,
  SurveyController,
} from './surveys/survey.controller.js';
import { OrganizationSurveysService } from './surveys/organization-surveys.service.js';
import { WaitEstimator } from './waitlist/wait-estimator.service.js';
import { WaitlistService } from './waitlist/waitlist.service.js';

import { VENUE_OCCUPANCY } from '../business/venue/venue-occupancy.port.js';
import { VenueBookingRow, VenueThemeNoticeRow } from './entities/venue-booking.entity.js';
import { EventVenueBookingController } from './event-venue-booking.controller.js';
import { EventVenueHoldController } from './event-venue-hold.controller.js';
import { VenueTeeTimesController } from './venue-tee-times.controller.js';
import { VenueAvailabilityController } from './venue-availability.controller.js';
import { VenueAvailabilityService } from './venue-availability.service.js';
import {
  EventVenuePaymentProofController,
  VenueBookingPaymentDecisionController,
  VenuePaymentProfileController,
} from './venue-manual-payment.controller.js';
import { VenueManualPaymentService } from './venue-manual-payment.service.js';
import { VenueBlocksController, VenuePromosController } from './venue-desk.controller.js';
import { VenueBlocksService } from './venue-blocks.service.js';
import { VenuePromosService } from './venue-promos.service.js';
import { VenuePaymentMediaOwnerContributor } from './venue-payment-media-owner.contributor.js';
import { VenueTeeService } from './venue-tee.service.js';
import { VenueTeeStore } from './venue-tee.store.js';
import { VenueBookingExtrasService } from './venue-booking-extras.service.js';
import { VenueBookingExtrasStore } from './venue-booking-extras.store.js';
import { VenueQuoteService } from './venue-quote.service.js';
import { VenueQuoteStore } from './venue-quote.store.js';
import { VenueRainCheckService } from './venue-rain-check.service.js';
import { VenueRainCheckStore } from './venue-rain-check.store.js';
import {
  BusinessVenueBookingRainCheckController,
  BusinessVenueRainChecksController,
  EventVenueRainChecksController,
} from './venue-rain-checks.controller.js';
import {
  BusinessVenueQuoteController,
  EventVenueQuoteController,
} from './venue-quotes.controller.js';
import { VenueHoldService } from './venue-hold.service.js';
import { EventVenuePaymentController } from './event-venue-payment.controller.js';
import { EventVenueLeagueController } from './event-venue-league.controller.js';
import {
  BusinessVenueExtensionsController,
  EventVenueExtensionsController,
} from './venue-booking-extensions.controller.js';
import { VenueBookingExtensionService } from './venue-booking-extension.service.js';
import { VenueBookingExtensionStore } from './venue-booking-extension.store.js';
import { VenueBookingPriceService } from './venue-booking-price.service.js';
import { EventVenueWaitlistController } from './event-venue-waitlist.controller.js';
import { VenueWaitlistListener } from './venue-waitlist.listener.js';
import { VenueWaitlistService } from './venue-waitlist.service.js';
import { VenueWaitlistStore } from './venue-waitlist.store.js';
import { VenueLeagueService } from './venue-league.service.js';
import { VenueLeagueStore } from './venue-league.store.js';
import { VenueBookingPaymentRow } from './entities/venue-booking-payment.entity.js';
import { VenuePaymentProfileRow } from './entities/venue-payment-profile.entity.js';
import { VenueBookingPaymentListener } from './venue-booking-payment.listener.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueReviewVerificationSource } from './venue-review-verification.source.js';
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
import { VENUE_LEAGUE_FACTS } from './venue-league-facts.port.js';
import { VenueTournamentHoldService } from './venue-tournament-hold.service.js';
import { VenueTournamentHoldStore } from './venue-tournament-hold.store.js';
import { VENUE_TOURNAMENT_HOLDS } from './venue-tournament-holds.port.js';
import { VenueTournamentHoldsController } from './venue-tournament-holds.controller.js';
import { VenueLeagueFactsProvider } from './venue-league-facts.provider.js';
import { VenueBookingFactsProvider } from './venue-booking-facts.provider.js';
import { RestaurantAnalyticsSource } from './analytics/restaurant-analytics.source.js';
import { FloorService } from './guest-manager/floor.service.js';
import { FloorRotationController } from './guest-manager/floor-rotation.controller.js';
import { FloorRotationService } from './guest-manager/floor-rotation.service.js';
import { FloorRotationStore } from './guest-manager/floor-rotation.store.js';
import { GuestManagerController } from './guest-manager/guest-manager.controller.js';
import { GuestManagerStore } from './guest-manager/guest-manager.store.js';
import { SeatingService } from './guest-manager/seating.service.js';
import { GuestbookService } from './guest-manager/guestbook.service.js';
import { GuestManagerReportsService } from './guest-manager/guest-manager-reports.service.js';
import { GuestManagerSettingsService } from './guest-manager/guest-manager-settings.service.js';
import { GuestOperationsController } from './guest-manager/guest-operations.controller.js';
import { GuestOperationsStore } from './guest-manager/guest-operations.store.js';
import { GuestTextsService } from './guest-manager/guest-texts.service.js';
import { PosRegistry } from './guest-manager/pos.port.js';
import { ToGoService } from './guest-manager/to-go.service.js';
import { TableCommitments } from './guest-manager/table-commitments.service.js';
import { MenuStore } from './menus/menu.store.js';
import { MenuService } from './menus/menu.service.js';
import { MenuVisionService } from './menus/menu-vision.service.js';
import { MenusController } from './menus/menus.controller.js';
import {
  OrderingLinksController,
  OrderingWebhookController,
  RestaurantMenusController,
} from './ordering/ordering.controller.js';
import {
  AdminOrderingReferralsController,
  OrderingReferralsController,
} from './ordering/ordering-referrals.controller.js';
import { AdminOrderingStatementsController } from './ordering/admin-ordering-statements.controller.js';
import { OrderingReferralsService } from './ordering/ordering-referrals.service.js';
import { OrderingStatementsService } from './ordering/ordering-statements.service.js';
import { OrderingRegistry } from './ordering/ordering.port.js';
import { OrderingService } from './ordering/ordering.service.js';
import { HostSkills } from './host/host-skills.js';
import { OrderingStore } from './ordering/ordering.store.js';
import { DinerAudienceRules } from './diner-audience-rules.js';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      VenueBookingRow,
      VenueThemeNoticeRow,
      VenueBookingPaymentRow,
      VenuePaymentProfileRow,
      ...RESTAURANT_SUITE_ENTITIES,
    ]),
  ],
  controllers: [
    VenueBookingsController,
    EventVenueBookingController,
    EventVenueHoldController,
    EventVenuePaymentController,
    // TASK-243m · `RST-6`: a weekly series booked and charged as a league.
    EventVenueLeagueController,
    // TASK-243o · `RST-6`: an accepted lane or court booking extended in place.
    EventVenueExtensionsController,
    BusinessVenueExtensionsController,
    // TASK-243n · `RST-6`: waiting for lanes at a full slot.
    EventVenueWaitlistController,
    // TASK-243c · `RST-7`: a golf course's tee times, public.
    VenueTeeTimesController,
    VenueAvailabilityController,
    VenuePaymentProfileController,
    VenueBlocksController,
    VenuePromosController,
    EventVenuePaymentProofController,
    VenueBookingPaymentDecisionController,
    // TASK-247b · `TRN-6`, `RST-7`: a course answers a tournament's request for its tee sheet.
    VenueTournamentHoldsController,
    BusinessVenueQuoteController,
    EventVenueQuoteController,
    BusinessVenueRainChecksController,
    BusinessVenueBookingRainCheckController,
    EventVenueRainChecksController,
    // P55 · §40's Events ▸ Venue Bookings, platform-wide.
    AdminVenueBookingsController,
    // P81 · `RST-1`: the guest, the account, the status link, the dashboard, the kiosk, §40.
    RestaurantsController,
    MeReservationsController,
    MeWaitlistController,
    WaitlistStatusController,
    BusinessReservationsController,
    // TASK-330 · `RST-8`: deciding the fee a reservation's policy fixed.
    BusinessReservationFeesController,
    BusinessWaitlistController,
    BusinessKiosksController,
    KioskController,
    // P85d · `REV-3`: the guest's texted link, and the venue's dashboard.
    SurveyController,
    BusinessSurveysController,
    // P101b · `ADS-3`: an organization's survey figures across its locations.
    OrganizationSurveysController,
    AdminRestaurantController,
    // P97a · `RST-2`: the Guest Manager's floor.
    GuestManagerController,
    // TASK-331 · `RST-8`: whose turn it is, and who may be a section's server.
    FloorRotationController,
    // P97b · `RST-2`: guestbook, texting, to-go, settings, calendar, daily report.
    GuestOperationsController,
    // P98a · `RST-3`: the menu manager and Menu Vision, ordering links, the guest's menu and
    // Order tap, and a provider's order callback.
    MenusController,
    OrderingLinksController,
    RestaurantMenusController,
    OrderingWebhookController,
    // TASK-106i · q882: recording a provider's statement, which reconciles its claims.
    AdminOrderingStatementsController,
    // TASK-339 · `MON-6`: every restaurant's Order taps and reported orders, read-only.
    OrderingReferralsController,
    AdminOrderingReferralsController,
  ],
  providers: [
    // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
    RestaurantAnalyticsSource,
    // P81 · `RST-1`: reservations, the remote waitlist, kiosk basics.
    RestaurantStore,
    // P101g · `ADS-3`: the `diners` audience rule, answered for one viewer at a serve.
    DinerAudienceRules,
    RestaurantCapabilities,
    RestaurantAnnouncer,
    RestaurantTimers,
    ReservationInventoryService,
    ReservationPartnerRegistry,
    ReservationSettingsService,
    ReservationAvailabilityService,
    ReservationService,
    // TASK-330 · `RST-8`: a no-show or late-cancellation fee, charged by a person.
    ReservationFeeStore,
    ReservationFeeService,
    WaitEstimator,
    WaitlistService,
    KioskService,
    KioskGuard,
    // P85d · `REV-3`: the guest experience survey.
    SurveyStore,
    SurveyAnalyser,
    SurveyService,
    OrganizationSurveysService,
    // P97a · `RST-2`: floor plans, tables, sections, seatings, assignments.
    GuestManagerStore,
    TableCommitments,
    FloorService,
    // TASK-331 · `RST-8`: the rotation, a read over today's seatings.
    FloorRotationStore,
    FloorRotationService,
    SeatingService,
    // P97b · `RST-2`: everything around the floor, and the POS port.
    GuestOperationsStore,
    PosRegistry,
    GuestbookService,
    GuestTextsService,
    ToGoService,
    GuestManagerSettingsService,
    GuestManagerReportsService,
    // P98a · `RST-3`: menus, Menu Vision, the ordering registry and commission attribution.
    MenuStore,
    MenuService,
    MenuVisionService,
    OrderingStore,
    OrderingRegistry,
    OrderingService,
    OrderingStatementsService,
    // TASK-339 · `MON-6`: the lists of Order taps and reported orders.
    OrderingReferralsService,
    // P99b · `AIP-1`: Host mode — the skills a call to the AI receptionist can run
    // here, registered with the `@Global()` `ReceptionistSkillRegistry` in its own
    // `onModuleInit`. Injected by nothing.
    HostSkills,

    VenueBookingStore,
    VenueBookingEvents,
    ThemeNoticeService,
    VenueBookingService,
    VenueHoldService,
    // TASK-243c · `RST-7`: places at a golf tee time.
    VenueTeeStore,
    VenueTeeService,
    VenueAvailabilityService,
    VenueManualPaymentService,
    VenueBlocksService,
    VenuePromosService,
    VenuePaymentMediaOwnerContributor,
    VenueBookingExtrasStore,
    VenueBookingExtrasService,
    VenueQuoteStore,
    VenueQuoteService,
    VenueRainCheckStore,
    VenueRainCheckService,
    VenueBookingPaymentService,
    VenueBookingPaymentListener,
    VenueLeagueStore,
    VenueLeagueService,
    VenueBookingExtensionStore,
    VenueBookingExtensionService,
    VenueBookingPriceService,
    VenueWaitlistStore,
    VenueWaitlistService,
    VenueWaitlistListener,
    // TASK-241g · `REV-4`: who verifiably booked a venue, for review labels.
    VenueReviewVerificationSource,
    VenueBookingTriggerListener,
    VenueOccupancyProvider,
    { provide: VENUE_OCCUPANCY, useExisting: VenueOccupancyProvider },
    // P77 · `CS-8`: whether the venue accepted, for the settlement's payout and deposit.
    VenueBookingFactsProvider,
    { provide: VENUE_BOOKING_FACTS, useExisting: VenueBookingFactsProvider },
    // TASK-248 (q1401): who organizes a league, for a tournament circuit that names it.
    VenueLeagueFactsProvider,
    { provide: VENUE_LEAGUE_FACTS, useExisting: VenueLeagueFactsProvider },
    // TASK-247b (q1412): a tournament's round held on a course's tee sheet.
    VenueTournamentHoldStore,
    VenueTournamentHoldService,
    { provide: VENUE_TOURNAMENT_HOLDS, useExisting: VenueTournamentHoldService },
    // Registered into `DataRightsRegistry` in its own `onModuleInit`. Injected by nothing.
    RestaurantDataRightsContributor,
  ],
  exports: [
    VENUE_OCCUPANCY,
    VENUE_BOOKING_FACTS,
    VENUE_LEAGUE_FACTS,
    VENUE_TOURNAMENT_HOLDS,
    // For `RestaurantJobsModule` alone (see the header).
    ReservationService,
    WaitlistService,
    SurveyService,
    GuestManagerSettingsService,
    // TASK-241d: the court payments the restaurant sweep settles and pays out.
    VenueBookingPaymentService,
    // TASK-243m: the league weeks the same sweep books and charges.
    VenueLeagueService,
    // TASK-243n: the lane waitlist the same sweep and its offer jobs pass.
    VenueWaitlistService,
    // P98a: where an ordering adapter registers (`register`), wherever it is written.
    OrderingRegistry,
  ],
})
export class RestaurantModule {}
