/**
 * `modules/dating` — the candidate engine and the filters (P65 · `DATE-2`),
 * the swipe feed's writes, the like quota and Backtrack (P66 · `DATE-1`;
 * PDD §4 `dating`, §10). Matches (P67), Liked You, Notes, SuperSwipe,
 * Spotlight, Discover (P68), Snooze and Incognito (P71) arrive in this folder
 * later and register into the registries these two tasks leave for them.
 *
 * ## Two modules
 *
 * This one — controllers, the engine, the filters, the cache, the exclusion
 * registry, the swipe store and log, the likes reader behind both tokens, and
 * the data-rights contributor — is what `api-core` serves and `api-worker`
 * needs for an erasure. The document source is `DatingIndexModule`, imported
 * by the indexer alone; the two share `DatingPreferencesModule`.
 *
 * ## What it imports: nothing but its own
 *
 * Every dependency crosses the boundary as an exported port of a `@Global()`
 * module: `DATING_PROFILES` and `ProfileFieldService` (`ProfileModule`),
 * `SOCIAL_GRAPH` (`SocialModule`), `PEOPLE_INDEX` (`SearchModule`),
 * `EntitlementResolver` and `QuotaService`, `ConfigStore`, `DataRightsRegistry`,
 * `StagingSeedRegistry`, `EventBusPublisher`, `CassandraService`, the `cache`
 * Redis. It reads no other module's table.
 *
 * ## What it exports
 *
 * `CandidateExclusionRegistry` and `CandidateEngine` (P65), and `DATING_LIKES`
 * (P66) — the read port P67 asks before it creates a match.
 */

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { CandidateCache } from './candidates/candidate-cache.js';
import { CandidateEngine } from './candidates/candidate-engine.service.js';
import { CandidateExclusionRegistry } from './candidates/candidate-exclusion.registry.js';
import { INCOMING_LIKES } from './candidates/incoming-likes.port.js';
import { MeDatingCandidatesController } from './candidates/me-dating-candidates.controller.js';
import { DATING_CONSUMABLE_ENTITIES } from './consumables/dating-consumables.entity.js';
import { DatingConsumablesStore } from './consumables/dating-consumables.store.js';
import { DiscoverService } from './consumables/discover.service.js';
import { LikedYouService } from './consumables/liked-you.service.js';
import { MeDatingConsumablesController } from './consumables/me-dating-consumables.controller.js';
import { NoteReviewRegistry } from './consumables/note-review.registry.js';
import { SignalService } from './consumables/signal.service.js';
import { SpotlightService } from './consumables/spotlight.service.js';
import { DatingDataRightsContributor } from './dating-data-rights.contributor.js';
import { MatchVerificationRequestService } from './matches/match-verification-request.service.js';
import { DatingPreferencesModule } from './dating-preferences.module.js';
import { DatingEvents } from './dating.events.js';
import { MatchChatGate } from './matches/match-chat.gate.js';
import {
  MatchExclusionContributor,
  MatchRelationContributor,
} from './matches/match-contributors.js';
import { MatchCreatedListener } from './matches/match-created.listener.js';
import { MatchFirstMoveListener } from './matches/match-first-move.listener.js';
import { MatchModeListener } from './matches/match-mode.listener.js';
import { MatchRow } from './matches/match.entity.js';
import { MatchService } from './matches/match.service.js';
import { MatchStore } from './matches/match.store.js';
import { EventDatingCodeRow } from './instant-match/event-dating-code.entity.js';
import { InstantMatchStore } from './instant-match/instant-match.store.js';
import { InstantMatchService } from './instant-match/instant-match.service.js';
import {
  EventDatingCodeController,
  InstantMatchController,
} from './instant-match/instant-match.controller.js';
import { MeDatingMatchesController } from './matches/me-dating-matches.controller.js';
import { DatingFiltersService } from './preferences/dating-filters.service.js';
import { MeDatingFiltersController } from './preferences/me-dating-filters.controller.js';
import { AdminDatingController } from './swipes/admin-dating.controller.js';
import { DatingStagingSeedContributor } from './swipes/dating-staging-seed.contributor.js';
import { DatingVisibilityModule } from './visibility/dating-visibility.module.js';
import { DatingVisibilityService } from './visibility/dating-visibility.service.js';
import { MeDatingVisibilityController } from './visibility/me-dating-visibility.controller.js';
import {
  IncognitoLeaderboardContributor,
  IncognitoPlanListener,
  NoteReviewContributor,
} from './visibility/visibility-contributors.js';
import { DatingSwipeRow } from './swipes/dating-swipe.entity.js';
import { DATING_LIKES } from './swipes/dating-likes.port.js';
import { LikeQuotaService } from './swipes/like-quota.service.js';
import { MeDatingSwipesController } from './swipes/me-dating-swipes.controller.js';
import { SwipeExclusionContributor } from './swipes/swipe-exclusion.contributor.js';
import { SwipeLikesReader } from './swipes/swipe-likes.reader.js';
import { SwipeLogService } from './swipes/swipe-log.service.js';
import { SwipeService } from './swipes/swipe.service.js';
import { SwipeStore } from './swipes/swipe.store.js';
import { AdminShareDateController } from './share-date/admin-share-date.controller.js';
import { DATE_SHARE_ENTITIES } from './share-date/date-share.entity.js';
import { DateShareService } from './share-date/date-share.service.js';
import { DateShareStore } from './share-date/date-share.store.js';
import { ShareDateChangeListener } from './share-date/share-date-change.listener.js';
import {
  ShareDateController,
  ShareDateLinkController,
} from './share-date/share-date.controller.js';
import { DatingAnalyticsSource } from './analytics/dating-analytics.source.js';
import { AdminDatingBeeController } from './bee/admin-dating-bee.controller.js';
import { BeeAdminService } from './bee/bee-admin.service.js';
import { BeeDataRightsContributor } from './bee/bee-data-rights.contributor.js';
import { BeePilotGate } from './bee/bee-pilot.gate.js';
import { BeeService } from './bee/bee.service.js';
import { BeeStore } from './bee/bee.store.js';
import { MeDatingBeeController } from './bee/me-dating-bee.controller.js';

@Module({
  imports: [
    DatingPreferencesModule,
    DatingVisibilityModule,
    TypeOrmModule.forFeature([
      DatingSwipeRow,
      MatchRow,
      ...DATING_CONSUMABLE_ENTITIES,
      ...DATE_SHARE_ENTITIES,
      EventDatingCodeRow,
    ]),
  ],
  controllers: [
    MeDatingFiltersController,
    MeDatingCandidatesController,
    MeDatingSwipesController,
    MeDatingMatchesController,
    MeDatingConsumablesController,
    AdminDatingController,
    // P69 · Share Date: the dater's routes, the public link, the manager.
    ShareDateController,
    ShareDateLinkController,
    AdminShareDateController,
    // P71 · Snooze and Incognito.
    MeDatingVisibilityController,
    // P87c · Instant Match: the holder's code and the scanner's answer.
    EventDatingCodeController,
    InstantMatchController,
    // P105b · Dates powered by Bee: the member's routes and §40's Bee console.
    MeDatingBeeController,
    AdminDatingBeeController,
  ],
  providers: [
    // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
    DatingAnalyticsSource,
    DatingEvents,
    DatingFiltersService,
    CandidateCache,
    CandidateExclusionRegistry,
    // P66: the swipes are the answer. One reader behind both tokens.
    SwipeStore,
    SwipeLogService,
    SwipeLikesReader,
    { provide: INCOMING_LIKES, useExisting: SwipeLikesReader },
    { provide: DATING_LIKES, useExisting: SwipeLikesReader },
    SwipeExclusionContributor,
    LikeQuotaService,
    SwipeService,
    CandidateEngine,
    /*
     * P67: the match. The store and the service; the three listeners
     * (`dating.swiped` → a match, `message.sent` → the first move,
     * `user.mode_changed` → pause/resume); the chat gate registered into
     * social's `ConversationRulesRegistry`; and the two contributors that
     * bind the seams P65 and P61 left (`'matches'` in the exclusion registry,
     * `isMatch` in profile's `ViewerRelationRegistry` and event's
     * `DateEventMatchRegistry`). `MatchService` is exported for
     * `DatingMatchJobsModule` alone.
     */
    MatchStore,
    MatchService,
    MatchCreatedListener,
    MatchFirstMoveListener,
    MatchModeListener,
    MatchChatGate,
    MatchExclusionContributor,
    MatchRelationContributor,
    /*
     * P68: Liked You, Notes, SuperSwipe, Spotlight, Discover. Credits are
     * spent through commerce's `WALLET` port (global); `NoteReviewRegistry` is
     * exported for P71's Review Before You Send; `DiscoverService` and the
     * store for `DatingDiscoverJobsModule` alone.
     */
    DatingConsumablesStore,
    NoteReviewRegistry,
    SignalService,
    SpotlightService,
    LikedYouService,
    DiscoverService,
    /*
     * P69: Share Date. Event facts come from `EVENT_DATE_FACTS` (the event
     * module, global); contacts are sealed through identity's `CONTACT_VAULT`;
     * the listener tells a share's contacts when its date changes.
     */
    DateShareStore,
    DateShareService,
    ShareDateChangeListener,
    DatingDataRightsContributor,
    // P70 · `VER-1`. "Ask match to verify".
    MatchVerificationRequestService,
    /*
     * P71 · `DATE-7`, `SOC-2`. Snooze and Incognito (the service, the plan
     * listener, Incognito off the leaderboards) and Review Before You Send
     * registered into the Note hook. `DatingVisibilityService` is exported for
     * `DatingMatchJobsModule`, whose worker runs `snooze-end` and
     * `incognito-recheck`.
     */
    DatingVisibilityService,
    IncognitoPlanListener,
    IncognitoLeaderboardContributor,
    NoteReviewContributor,
    DatingStagingSeedContributor,
    /*
     * P87c · `EVT-10`. Instant Match reads the event through `EVENT_RSVPS`
     * and the attendee list through `EventAttendanceRegistry` — both exported
     * by the `@Global()` event module, so this imports nothing — and reaches
     * the pair's own rules through `SwipeService.assertSwipeable` and
     * `MatchService.createFromEventScan`.
     */
    InstantMatchStore,
    InstantMatchService,
    /*
     * P105b · `DATE-7` (ADR-161). Bee reads the pilot through the `@Global()`
     * flags module's `ExperimentsService` (as `ExperimentsReader`), the model
     * through `AI_ENGINE`, and the pair's own rules through the engine,
     * `SwipeService.assertSwipeable` and `MatchService.createFromBee`.
     */
    BeeStore,
    BeePilotGate,
    BeeService,
    BeeAdminService,
    BeeDataRightsContributor,
  ],
  exports: [
    CandidateExclusionRegistry,
    CandidateEngine,
    DATING_LIKES,
    MatchService,
    NoteReviewRegistry,
    DiscoverService,
    DatingConsumablesStore,
    DatingVisibilityService,
  ],
})
export class DatingModule {}
