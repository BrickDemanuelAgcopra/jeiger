/**
 * The half of `modules/dating` the indexer runs (P65 · `DATE-2`).
 *
 * One provider that does its work in `onModuleInit` — `PeopleSearchContributor`
 * registers the `people` source into `SearchDocumentRegistry` — and the
 * registry P71's `'snooze'` contributor registers into (Incognito is per
 * viewer, so it is the engine's read-time filter rather than an index hide). `IndexerModule` imports this and not `DatingModule`: the indexer has no
 * `SocialModule`, and the engine's `SOCIAL_GRAPH` would leave it unable to
 * boot for want of a block list it would never read.
 *
 * Every other dependency is a `@Global()` module or an exported port:
 * `DATING_PROFILES` (`ProfileModule`), `SearchDocumentRegistry`
 * (`SearchModule`), `EntitlementResolver`, `ConfigStore`.
 */

import { Module } from '@nestjs/common';

import { DatingPreferencesModule } from './dating-preferences.module.js';
import { CandidateVisibilityRegistry } from './index/candidate-visibility.registry.js';
import { PeopleSearchContributor } from './index/people-search.contributor.js';
import { DatingVisibilityModule } from './visibility/dating-visibility.module.js';
import { SnoozeVisibilityContributor } from './visibility/snooze-visibility.contributor.js';

@Module({
  imports: [DatingPreferencesModule, DatingVisibilityModule],
  // P71: `'snooze'` registers into the visibility registry it sits beside.
  providers: [CandidateVisibilityRegistry, PeopleSearchContributor, SnoozeVisibilityContributor],
  exports: [CandidateVisibilityRegistry],
})
export class DatingIndexModule {}
