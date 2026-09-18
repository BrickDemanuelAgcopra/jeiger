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
import { DatingDataRightsContributor } from './dating-data-rights.contributor.js';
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
import { MeDatingMatchesController } from './matches/me-dating-matches.controller.js';
import { DatingFiltersService } from './preferences/dating-filters.service.js';
import { MeDatingFiltersController } from './preferences/me-dating-filters.controller.js';
import { AdminDatingController } from './swipes/admin-dating.controller.js';
import { DatingStagingSeedContributor } from './swipes/dating-staging-seed.contributor.js';
import { DatingSwipeRow } from './swipes/dating-swipe.entity.js';
import { DATING_LIKES } from './swipes/dating-likes.port.js';
import { LikeQuotaService } from './swipes/like-quota.service.js';
import { MeDatingSwipesController } from './swipes/me-dating-swipes.controller.js';
import { SwipeExclusionContributor } from './swipes/swipe-exclusion.contributor.js';
import { SwipeLikesReader } from './swipes/swipe-likes.reader.js';
import { SwipeLogService } from './swipes/swipe-log.service.js';
import { SwipeService } from './swipes/swipe.service.js';
import { SwipeStore } from './swipes/swipe.store.js';

@Module({
  imports: [DatingPreferencesModule, TypeOrmModule.forFeature([DatingSwipeRow, MatchRow])],
  controllers: [
    MeDatingFiltersController,
    MeDatingCandidatesController,
    MeDatingSwipesController,
    MeDatingMatchesController,
    AdminDatingController,
  ],
  providers: [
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
    DatingDataRightsContributor,
    DatingStagingSeedContributor,
  ],
  exports: [CandidateExclusionRegistry, CandidateEngine, DATING_LIKES, MatchService],
})
export class DatingModule {}
