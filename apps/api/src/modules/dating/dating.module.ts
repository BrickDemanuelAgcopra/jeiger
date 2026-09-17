/**
 * `modules/dating` — the candidate engine and the filters (P65 · `DATE-2`;
 * PDD §4 `dating`, §10). Swipes (P66), matches (P67), Liked You, Notes,
 * SuperSwipe, Spotlight, Discover (P68), Snooze and Incognito (P71) arrive in
 * this folder later and register into the two registries this task leaves
 * for them.
 *
 * ## Two modules
 *
 * This one — controllers, the engine, the filters, the cache, the exclusion
 * registry, the incoming-likes port and the data-rights contributor — is what
 * `api-core` serves and `api-worker` needs for an erasure. The document
 * source is `DatingIndexModule`, imported by the indexer alone; the two share
 * `DatingPreferencesModule`.
 *
 * ## What it imports: nothing but its own
 *
 * Every dependency crosses the boundary as an exported port of a `@Global()`
 * module: `DATING_PROFILES` and `ProfileFieldService` (`ProfileModule`),
 * `SOCIAL_GRAPH` (`SocialModule`), `PEOPLE_INDEX` (`SearchModule`),
 * `EntitlementResolver`, `ConfigStore`, `DataRightsRegistry`,
 * `EventBusPublisher`, the `cache` Redis. It reads no other module's table.
 */

import { Module } from '@nestjs/common';

import { CandidateCache } from './candidates/candidate-cache.js';
import { CandidateEngine } from './candidates/candidate-engine.service.js';
import { CandidateExclusionRegistry } from './candidates/candidate-exclusion.registry.js';
import { INCOMING_LIKES, NoIncomingLikes } from './candidates/incoming-likes.port.js';
import { MeDatingCandidatesController } from './candidates/me-dating-candidates.controller.js';
import { DatingDataRightsContributor } from './dating-data-rights.contributor.js';
import { DatingPreferencesModule } from './dating-preferences.module.js';
import { DatingEvents } from './dating.events.js';
import { DatingFiltersService } from './preferences/dating-filters.service.js';
import { MeDatingFiltersController } from './preferences/me-dating-filters.controller.js';

@Module({
  imports: [DatingPreferencesModule],
  controllers: [MeDatingFiltersController, MeDatingCandidatesController],
  providers: [
    DatingEvents,
    DatingFiltersService,
    CandidateCache,
    CandidateExclusionRegistry,
    // P66 replaces the class; the token stays.
    { provide: INCOMING_LIKES, useClass: NoIncomingLikes },
    CandidateEngine,
    DatingDataRightsContributor,
  ],
  exports: [CandidateExclusionRegistry, CandidateEngine],
})
export class DatingModule {}
