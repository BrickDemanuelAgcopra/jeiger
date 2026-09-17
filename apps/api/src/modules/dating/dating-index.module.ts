/**
 * The half of `modules/dating` the indexer runs (P65 · `DATE-2`).
 *
 * One provider that does its work in `onModuleInit` — `PeopleSearchContributor`
 * registers the `people` source into `SearchDocumentRegistry` — and the
 * registry P71's Snooze and Incognito will register into, exported so they
 * can. `IndexerModule` imports this and not `DatingModule`: the indexer has no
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

@Module({
  imports: [DatingPreferencesModule],
  providers: [CandidateVisibilityRegistry, PeopleSearchContributor],
  exports: [CandidateVisibilityRegistry],
})
export class DatingIndexModule {}
