/**
 * `modules/event` — the unified event engine's core (PDD §4 `event`; `EVT-1`,
 * `EVT-2`, `EVT-3`, `EVT-5`, `EVT-6`; `HOME-4`).
 *
 * P23 opened the module with one slice, `event_drafts`. P43 builds the aggregate
 * and fills the seams earlier prompts left for it:
 *
 * | Seam | Behaviour before P43 | Opened by |
 * |---|---|---|
 * | `SearchDocumentRegistry`'s `event` index | "No document source", nothing maintained | P21 |
 * | `event.published` CDC subscription | a subscriber with no publisher | P21 |
 * | `MEDIA_OWNER_TYPES`' `event` | 403 on every upload | P17 |
 * | `ContentSubjectRegistry`'s `event` | every review and collection save a 404 | P22 |
 * | `event_drafts.converted_event_id` | a column nothing stamped | P23 |
 *
 * ## Not `forRoot`; `@Global()` since P44, for one export
 *
 * No background work — no queue, no processor. P44's venue booking was the
 * first module to need to ask about an event, and it asks through
 * `EVENT_BOOKINGS` — the `GROUP_EVENTS` shape: a narrow read port, `@Global()`
 * so `modules/restaurant` injects a token and imports nothing. P45's cost-share
 * added its own port beside it, `EVENT_NEGOTIATION`, rather than widen this one:
 * cost-share decides the state, the scheme, the estimate and the shares, and
 * this module stores them.
 *
 * P48's RSVPs added a third port, `EVENT_RSVPS` (facts, visibility, role), and
 * `EventAttendanceRegistry`, where `modules/rsvp` says which events a person
 * attends so the calendar can list them without reading `rsvps`.
 *
 * P49 (`EVT-8`, `EVT-9`) added recurrence, online details and Zoom meetings,
 * saving, `.ics` export and Google Calendar push. Its two queues' workers and
 * schedules are in `EventJobsModule`, imported by `api-worker` alone; the
 * services those workers need are exported from here. It reaches for
 * `CREDENTIAL_VAULT` (identity) for the connections' tokens.
 *
 * ## What it reaches for
 *
 * `ProductService`, `VenueService` (`@Global()` `BusinessModule`); `TopicService`,
 * `CategoryService` (`TaxonomyModule`); `LocationService` (`GeoModule`);
 * `RbacService`, `ConfigStore`, `AuditService` (`ConfigModule`);
 * `EntitlementResolver` (`EntitlementModule`); `NotificationsService`;
 * `GROUP_EVENTS` (`GroupModule`, P43's addition); `CONTACT_VAULT`
 * (`IdentityModule`, P43's addition); the Redis cache; `SearchDocumentRegistry`,
 * `MediaOwnerRegistry`, `ContentSubjectRegistry` and `DataRightsRegistry`.
 * Every one an exported service, port or registry of a `@Global()` module.
 *
 * ## Composition roots
 *
 * `app.module.ts` for the routes; `api-worker.module.ts` because the data-rights
 * contributor must exist where the erasure job runs; `indexer.module.ts` because
 * `EventSearchContributor` must exist where the index is maintained. A module
 * absent from either of the last two is rows that silently survive an erasure,
 * or rows that are silently never indexed.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { EventAccess } from './access/event-access.service.js';
import { NetworkEventRules } from './network/network-event-rules.js';
import { EVENT_AI_DRAFTER } from './ai/event-ai-drafter.js';
import { AiEventDrafter } from './ai/ai-event-drafter.js';
import { EventPlannerService } from './ai/event-planner.service.js';
import { EVENT_BOOKINGS } from './bookings/event-bookings.port.js';
import { PUBLIC_EVENTS } from './public-api/public-events.port.js';
import { PublicEventsSource } from './public-api/public-events.source.js';
import { EventBookingsProvider } from './bookings/event-bookings.provider.js';
import { EVENT_DATE_FACTS } from './share/event-date-facts.port.js';
import { EventDateFactsProvider } from './share/event-date-facts.provider.js';
import { EventAttendanceRegistry } from './calendar/event-attendance.registry.js';
import { EventPublishGuardRegistry } from './lifecycle/event-publish-guard.registry.js';
import { EventCalendarService } from './calendar/event-calendar.service.js';
import { EventDraftDataRightsContributor } from './drafts/event-draft-data-rights.contributor.js';
import { EventDraftService } from './drafts/event-draft.service.js';
import { EventDraftStore } from './drafts/event-draft.store.js';
import { EventDraftsController } from './drafts/event-drafts.controller.js';
import {
  EventHostRow,
  EventParticipantRow,
  EventThemeRow,
  EventTypeRuleRow,
} from './entities/event-children.entity.js';
import { EventDraftRow } from './entities/event-draft.entity.js';
import { EventRow } from './entities/event.entity.js';
import {
  EventTemplateApplicationRow,
  EventTemplateRow,
  EventTemplateVersionRow,
} from './entities/event-template.entity.js';
import { MeEventTemplatesController } from './templates/me-event-templates.controller.js';
import { EventTemplateService } from './templates/event-template.service.js';
import { EventTemplateStore } from './templates/event-template.store.js';
import { EventParticipantsController } from './event-participants.controller.js';
import { EventEvents } from './event.events.js';
import { EventStore } from './event.store.js';
import { AdminEventsController } from './admin-events.controller.js';
import { AdminOfficialEventsController } from './admin-official-events.controller.js';
import { OfficialEventRules } from './official/official-event-rules.js';
import { EventsController } from './events.controller.js';
import { EventFormRulesController } from './form-rules.controller.js';
import { EventCalendarDataRightsContributor } from './calendar/event-calendar-data-rights.contributor.js';
import { CalendarFeedController } from './calendar/feed/calendar-feed.controller.js';
import { CalendarFeeds } from './calendar/feed/calendar-feed.service.js';
import { CalendarSyncJobs } from './calendar/google/calendar-sync.jobs.js';
import { CalendarSyncListener } from './calendar/google/calendar-sync.listener.js';
import { CalendarSyncStore } from './calendar/google/calendar-sync.store.js';
import { GoogleCalendarSync } from './calendar/google/google-calendar-sync.service.js';
import {
  CalendarFeedTokenRow,
  CalendarSyncItemRow,
  EventSeriesRow,
  IntegrationConnectionRow,
  SavedEventRow,
} from './entities/event-calendar.entity.js';
import { IntegrationConnectionStore } from './integrations/integration-connection.store.js';
import { IntegrationConnections } from './integrations/integration-connections.service.js';
import { INTEGRATION_FETCH, IntegrationHttp } from './integrations/integration-http.js';
import { IntegrationProviderRegistry } from './integrations/integration-provider.registry.js';
import { IntegrationsController } from './integrations/integrations.controller.js';
import { EventConfigContext } from './lifecycle/event-config-context.js';
import { EventOnlineAccess } from './online/event-online-access.service.js';
import { EventOnlineController } from './online/event-online.controller.js';
import { EventOnlineRules } from './online/event-online-rules.js';
import { ZoomMeetingListener } from './online/zoom/zoom-meeting.listener.js';
import { ZoomMeetings } from './online/zoom/zoom-meetings.service.js';
import { EventSeriesController } from './recurrence/event-series.controller.js';
import { EventSeriesService } from './recurrence/event-series.service.js';
import { EventSeriesStore } from './recurrence/event-series.store.js';
import { SavedEventChangeListener } from './saved/saved-event-change.listener.js';
import { SavedEventsController } from './saved/saved-events.controller.js';
import { SavedEvents } from './saved/saved-events.service.js';
import { EventAttendees } from './attendees/event-attendees.service.js';
import { EventReviewEligibility } from './content/event-review-eligibility.service.js';
import { EventContentSummaries } from './content/event-content-summary.service.js';
import { EventChatController } from './chat/event-chat.controller.js';
import { EventChats } from './chat/event-chat.service.js';
import { RsvpChatListener } from './chat/rsvp-chat.listener.js';
import { EventCommentDataRightsContributor } from './comments/event-comment-data-rights.contributor.js';
import { EventCommentEnforcementListener } from './comments/event-comment-enforcement.listener.js';
import { EventCommentStore } from './comments/event-comment.store.js';
import {
  EventCommentController,
  EventCommentReportsController,
  EventCommentsController,
} from './comments/event-comments.controller.js';
import { EventComments } from './comments/event-comments.service.js';
import {
  EventChatRow,
  EventCommentLikeRow,
  EventCommentReportRow,
  EventCommentRow,
} from './entities/event-comment.entity.js';
import { EventCapabilities } from './gating/event-capabilities.service.js';
import { EventService } from './lifecycle/event.service.js';
import { MeEventsController } from './me-events.controller.js';
import { GroupEventsController } from './group-events.controller.js';
import { EVENT_NEGOTIATION } from './negotiation/event-negotiation.port.js';
import { EventInviteeSource } from './invitees/event-invitee.source.js';
import { CohostAnnouncer } from './cohosts/cohost-announcer.js';
import { CohostCancelListener } from './cohosts/cohost-cancel.listener.js';
import { CohostService } from './cohosts/cohost.service.js';
import { CohostsController, MeCohostInvitationsController } from './cohosts/cohosts.controller.js';
import { EventCohostRow } from './cohosts/event-cohost.entity.js';
import { EventCohostStore } from './cohosts/event-cohost.store.js';
import {
  EventInvitationStyleController,
  InvitationStyleTemplatesController,
} from './style/invitation-style.controller.js';
import {
  EventInvitationStyleRow,
  InvitationStyleTemplateRow,
} from './style/invitation-style.entity.js';
import { InvitationStyleService } from './style/invitation-style.service.js';
import { InvitationStyleStore } from './style/invitation-style.store.js';
import { EventPreviewImageController } from './preview/event-preview-image.controller.js';
import { EventPreviewImageService } from './preview/event-preview-image.service.js';
import { EventShareQrController } from './share-qr/event-share-qr.controller.js';
import { EventShareQrService } from './share-qr/event-share-qr.service.js';
import { InviteeSourceRegistry } from './invitees/invitee-source.registry.js';
import { InviteeSuggestionsController } from './invitees/invitee-suggestions.controller.js';
import { InviteeSuggestionsService } from './invitees/invitee-suggestions.service.js';
import { EVENT_SEND_PUBLICATION } from './negotiation/event-send-publication.port.js';
import { EVENT_GAME_CANCEL } from './negotiation/event-game-cancel.port.js';
import { EventGameCancelProvider } from './negotiation/event-game-cancel.provider.js';
import { EVENT_INVITATION_STYLE } from './style/event-invitation-style.port.js';
import { EventInvitationStyleProvider } from './style/event-invitation-style.provider.js';
import { EventSendPublicationProvider } from './negotiation/event-send-publication.provider.js';
import { EventNegotiationProvider } from './negotiation/event-negotiation.provider.js';
import { EventParticipantService } from './participants/event-participant.service.js';
import { InviteThrottle } from './participants/invite-throttle.js';
import {
  EventMediaOwnerContributor,
  EventSubjectContributor,
} from './registrations/event-registrations.js';
import { EventInviteQuota } from './rsvps/event-invite-quota.provider.js';
import {
  EVENT_INVITE_QUOTA,
  EVENT_MEETUP_PARTICIPANTS,
  EVENT_RSVPS,
} from './rsvps/event-rsvps.port.js';
import { EventRsvpsProvider } from './rsvps/event-rsvps.provider.js';
import { EventAffinityContributor } from './search/event-affinity.contributor.js';
import { EventSearchContributor } from './search/event-search.contributor.js';
import { DateEventMatchRegistry } from './participants/date-event-match.registry.js';
import { EventGroupSignalContributor } from './signals/event-group-signal.contributor.js';
import { EventAnalyticsSource } from './analytics/event-analytics.source.js';
import { MeetupAddressGateRegistry } from './access/meetup-address-gate.registry.js';
import { MeetupMediaGateRegistry } from './access/meetup-media-gate.registry.js';
import { EventOccasionController } from './occasion/event-occasion.controller.js';
import { EventOccasionRow } from './occasion/event-occasion.entity.js';
import { EventOccasionService } from './occasion/event-occasion.service.js';
import { EventGuestListRegistry } from './access/event-guest-list.registry.js';
import { EventVisibilityController } from './visibility/event-visibility.controller.js';
import { EventGameResultsController } from './results/event-game-results.controller.js';
import { EventDatePollController } from './date-poll/event-date-poll.controller.js';
import { EventDatePollService } from './date-poll/event-date-poll.service.js';
import { EventGameResultsService } from './results/event-game-results.service.js';
import { GameResultRatingsRegistry } from './results/game-result-ratings.port.js';
import { EventVisibilityRow } from './visibility/event-visibility.entity.js';
import { EventVisibilityService } from './visibility/event-visibility.service.js';
import { EventVisibilityStore } from './visibility/event-visibility.store.js';
import { EventVenueSetupController } from './venue-setup/event-venue-setup.controller.js';
import { EventVenueSetupRow } from './venue-setup/event-venue-setup.entity.js';
import { EventVenueSetupService } from './venue-setup/event-venue-setup.service.js';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EventVenueSetupRow,
      EventOccasionRow,
      EventVisibilityRow,
      EventDraftRow,
      EventRow,
      EventThemeRow,
      EventParticipantRow,
      EventHostRow,
      EventCohostRow,
      InvitationStyleTemplateRow,
      EventInvitationStyleRow,
      EventTypeRuleRow,
      EventSeriesRow,
      SavedEventRow,
      CalendarFeedTokenRow,
      IntegrationConnectionRow,
      CalendarSyncItemRow,
      // P50.
      EventCommentRow,
      EventCommentLikeRow,
      EventCommentReportRow,
      EventChatRow,
      // P87b · `EVT-10`.
      EventTemplateRow,
      EventTemplateVersionRow,
      EventTemplateApplicationRow,
    ]),
  ],
  controllers: [
    // `EventDraftsController` first. It declares `GET /events/drafts`, which
    // `EventsController`'s `GET /events/:eventId` would otherwise swallow — Nest
    // registers routes in the order controllers are listed.
    EventDraftsController,
    // P52: `GET /events/form-rules`, before `GET /events/:eventId` for the same reason.
    EventFormRulesController,
    EventsController,
    EventVenueSetupController,
    EventOccasionController,
    EventVisibilityController,
    EventGameResultsController,
    EventDatePollController,
    EventParticipantsController,
    // TASK-170 · `EVT-11`: the invitee picker, its own segment under `/events/:eventId`.
    InviteeSuggestionsController,
    // TASK-170 · `EVT-13`: a shared link's picture, its own segment under `/events/:eventId`.
    EventPreviewImageController,
    // TASK-174 · `EVT-13`: the share QR (q1282).
    EventShareQrController,
    // TASK-171 · `EVT-14`: co-hosts, their own segment under `/events/:eventId`, and `/me`'s list.
    CohostsController,
    MeCohostInvitationsController,
    // TASK-172 · `EVT-15`: its own segment under `/events/:eventId`, and the library.
    EventInvitationStyleController,
    InvitationStyleTemplatesController,
    // P87b · `EVT-10`. Under `/me`, so no literal competes with `GET /events/:eventId`.
    MeEventTemplatesController,
    MeEventsController,
    // P51 · GRP-1: a group page’s events.
    GroupEventsController,
    // P49.
    EventSeriesController,
    EventOnlineController,
    SavedEventsController,
    CalendarFeedController,
    IntegrationsController,
    // P50.
    EventCommentsController,
    EventCommentController,
    EventCommentReportsController,
    EventChatController,
    // P55 · §40's Events console. `GET /admin/events/rules` is declared inside
    // it before `GET /admin/events/:eventId`, for the same reason
    // `EventFormRulesController` is listed before `EventsController`.
    AdminEventsController,
    AdminOfficialEventsController,
  ],
  providers: [
    // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
    EventAnalyticsSource,
    EventDraftStore,
    EventDraftService,
    EventStore,
    EventEvents,
    EventAccess,
    EventVenueSetupService,
    EventOccasionService,
    // TASK-258b: public, unlisted or private, and who is on a private event's list.
    EventVisibilityStore,
    EventVisibilityService,
    EventGuestListRegistry,
    // TASK-262: a game's scores, and where the ratings register (TASK-262b).
    EventGameResultsService,
    // TASK-260: a party's date poll.
    EventDatePollService,
    GameResultRatingsRegistry,
    // P100b · `NET-1`: what a network event is, for every surface above (ADR-136).
    NetworkEventRules,
    EventCapabilities,
    OfficialEventRules,
    EventService,
    EventParticipantService,
    InviteThrottle,
    // TASK-170 · `EVT-11`: social, group and rsvp register sources here (q1266).
    InviteeSourceRegistry,
    InviteeSuggestionsService,
    // TASK-173 · q1276: the rsvp module registers who may see a Meetup's address.
    MeetupAddressGateRegistry,
    MeetupMediaGateRegistry,
    EventInviteeSource,
    EventPreviewImageService,
    EventShareQrService,
    // TASK-171 · `EVT-14`.
    EventCohostStore,
    CohostService,
    CohostAnnouncer,
    CohostCancelListener,
    // TASK-172 · `EVT-15`.
    InvitationStyleStore,
    InvitationStyleService,
    // P87b · `EVT-10`.
    EventTemplateStore,
    EventTemplateService,
    // P61. `date_event.require_match`; the dating module registers its match check (P67).
    DateEventMatchRegistry,
    EventCalendarService,
    // P48. RSVPs attend events too; `modules/rsvp` registers here.
    EventAttendanceRegistry,
    EventPublishGuardRegistry,
    EventBookingsProvider,
    { provide: EVENT_BOOKINGS, useExisting: EventBookingsProvider },
    // P91 · `INT-1`: what the public Events API may read — `canView(null)`'s answer, whole.
    PublicEventsSource,
    { provide: PUBLIC_EVENTS, useExisting: PublicEventsSource },
    // P69. Share Date (modules/dating) reads a Date Event's slot, place and people.
    EventDateFactsProvider,
    { provide: EVENT_DATE_FACTS, useExisting: EventDateFactsProvider },
    // P45. Cost-share decides the negotiation columns; this module stores them.
    EventNegotiationProvider,
    { provide: EVENT_NEGOTIATION, useExisting: EventNegotiationProvider },
    // TASK-170 · `EVT-12`. A publish a send can take back (PRD §12 q1263).
    EventSendPublicationProvider,
    { provide: EVENT_SEND_PUBLICATION, useExisting: EventSendPublicationProvider },
    // TASK-211 · `RPS-5`. The RPS loser's "Cancel the date" (PRD §12 q1338).
    EventGameCancelProvider,
    { provide: EVENT_GAME_CANCEL, useExisting: EventGameCancelProvider },
    // TASK-172 · `EVT-15`. The style's colours, for the invitation email.
    EventInvitationStyleProvider,
    { provide: EVENT_INVITATION_STYLE, useExisting: EventInvitationStyleProvider },
    // P48. What an RSVP needs to know about its event.
    EventRsvpsProvider,
    { provide: EVENT_RSVPS, useExisting: EventRsvpsProvider },
    // TASK-173 · `RSVP-8`: a Meetup's cost-share participants, mirrored as guests.
    { provide: EVENT_MEETUP_PARTICIPANTS, useExisting: EventRsvpsProvider },
    EventInviteQuota,
    { provide: EVENT_INVITE_QUOTA, useExisting: EventInviteQuota },
    // P84a · `EVT-3`. The binding P43 left as a throwing stub.
    AiEventDrafter,
    { provide: EVENT_AI_DRAFTER, useExisting: AiEventDrafter },
    // P84a · `AI-1`. Feature map §33's planner; suggests, never writes.
    EventPlannerService,
    // Registrations into other modules' registries. Injected by nothing.
    EventDraftDataRightsContributor,
    EventSearchContributor,
    // P83c. The second search seam: what a viewer is interested in (`SRCH-4`).
    EventAffinityContributor,
    EventMediaOwnerContributor,
    EventSubjectContributor,
    // P49 · `EVT-8`, `EVT-9`.
    EventConfigContext,
    EventOnlineRules,
    EventOnlineAccess,
    // P50. The one answer to "attending".
    EventAttendees,
    EventReviewEligibility,
    EventContentSummaries,
    EventCommentStore,
    EventComments,
    EventChats,
    EventCommentEnforcementListener,
    RsvpChatListener,
    EventCommentDataRightsContributor,
    EventGroupSignalContributor,
    EventSeriesStore,
    EventSeriesService,
    SavedEvents,
    CalendarFeeds,
    CalendarSyncStore,
    CalendarSyncJobs,
    GoogleCalendarSync,
    IntegrationProviderRegistry,
    IntegrationConnectionStore,
    IntegrationConnections,
    { provide: INTEGRATION_FETCH, useValue: globalThis.fetch.bind(globalThis) },
    IntegrationHttp,
    ZoomMeetings,
    ZoomMeetingListener,
    SavedEventChangeListener,
    CalendarSyncListener,
    EventCalendarDataRightsContributor,
  ],
  exports: [
    EVENT_BOOKINGS,
    PUBLIC_EVENTS,
    EVENT_DATE_FACTS,
    EVENT_NEGOTIATION,
    EVENT_SEND_PUBLICATION,
    EVENT_GAME_CANCEL,
    EVENT_INVITATION_STYLE,
    EVENT_RSVPS,
    EVENT_MEETUP_PARTICIPANTS,
    EVENT_INVITE_QUOTA,
    EventAttendanceRegistry,
    EventPublishGuardRegistry,
    // TASK-170: where social, group and rsvp register who the invitee picker may suggest.
    InviteeSourceRegistry,
    MeetupAddressGateRegistry,
    MeetupMediaGateRegistry,
    // P61: where P67's dating module registers "are these two a match?".
    DateEventMatchRegistry,
    // P49: what `EventJobsModule`'s workers run.
    EventSeriesService,
    GoogleCalendarSync,
    IntegrationConnectionStore,
    CalendarSyncJobs,
    // P50: what `EventJobsModule`'s retention worker runs.
    EventCommentStore,
    EventChats,
    // TASK-251b: what `EventJobsModule`'s game call-off worker runs.
    EventOccasionService,
    // TASK-258b: the lists outside this module ask which events are not public, and
    // the rsvp module registers a private Meetup's guest list.
    EventVisibilityStore,
    EventGuestListRegistry,
    GameResultRatingsRegistry,
  ],
})
export class EventModule {}
