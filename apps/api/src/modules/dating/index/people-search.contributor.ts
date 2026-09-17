/**
 * `people_index` — what a dater looks like to the candidate engine
 * (P65 · `DATE-2`; PDD §10, §11; ADR-073 §2–3).
 *
 * `SearchDocumentRegistry` carried an unclaimed `people` entry since P21.
 * This module claims it the way `GroupSearchContributor` claims `group` —
 * except that the rows are not this module's. `profiles`,
 * `profile_field_values` and `user_badges` are `modules/profile`'s, read
 * through `DATING_PROFILES`; what *is* this module's is the decision of what
 * a candidate document contains, the preferences on it, the visibility
 * registry P71 registers into, and the `fast_track` answer.
 *
 * ## `fast_track` is asked at index time, per candidate
 *
 * "Premium+ priority" is a plan entitlement, and the only way to know one
 * without naming a plan is `can()`. It is asked here, with the candidate's
 * home country (both geo hooks claim every key, and a caller with no country
 * is refused once any rule exists), and kept fresh by the CDC consumer
 * reindexing on `subscription.changed`. Every decision is recorded on the
 * PDD §17 deny-reason panel, so a reindex of a thousand daters emits a
 * thousand `fast_track` decisions — ADR-073 records that the panel will show
 * them.
 *
 * ## Batches
 *
 * A reindex page is `DATING_PROFILES.candidateFactsOf` (three queries and one
 * geo lookup per distinct location), one preferences query, one registry
 * pass, and `can()` per live candidate in bounded parallel — the matrix is
 * cached per account, so the cost is Redis round trips, not rows.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  DATING_PROFILES,
  type DatingProfileFacts,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import { SearchDocumentRegistry } from '../../search/index/document-source.registry.js';
import type { SearchDocumentOrDeletion } from '../../search/index/search-document.types.js';
import { DatingPreferencesStore } from '../preferences/dating-preferences.store.js';
import { CandidateVisibilityRegistry } from './candidate-visibility.registry.js';
import { toPeopleDocument } from './people-document.builder.js';

/** `can()` calls in flight per batch. */
const PRIORITY_CONCURRENCY = 16;

@Injectable()
export class PeopleSearchContributor implements OnModuleInit {
  constructor(
    private readonly registry: SearchDocumentRegistry,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    private readonly preferences: DatingPreferencesStore,
    private readonly visibility: CandidateVisibilityRegistry,
    private readonly resolver: EntitlementResolver,
    private readonly config: ConfigStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      index: 'people',
      load: async (ids) => this.load(ids),
      scan: async (cursor, size) => {
        const ids = await this.profiles.scanDatingEnabled(cursor, size);
        return { ids, cursor: ids.length < size ? null : (ids.at(-1) ?? null) };
      },
    });
  }

  /** Documents for these ids, in the same order, `null` where one should not be indexed. */
  async load(ids: readonly string[]): Promise<SearchDocumentOrDeletion[]> {
    if (ids.length === 0) return [];

    const [facts, offEffects] = await Promise.all([
      this.profiles.candidateFactsOf(ids),
      this.config.get('dating.mode_off_effects'),
    ]);
    const live = [...facts.values()].filter(
      (fact) => fact.datingEnabled || !offEffects.hiddenFromCandidates,
    );
    if (live.length === 0) return ids.map(() => null);

    const liveIds = live.map((fact) => fact.userId);
    const [preferences, hidden, priority] = await Promise.all([
      this.preferences.findMany(liveIds),
      this.visibility.hiddenAmong(liveIds),
      this.priorityOf(live),
    ]);

    const documents = new Map(
      live.map((fact) => [
        fact.userId,
        toPeopleDocument({
          facts: fact,
          preferences: preferences.get(fact.userId),
          hidden: hidden.has(fact.userId),
          priority: priority.get(fact.userId) ?? false,
          offEffects,
        }),
      ]),
    );
    return ids.map((id) => documents.get(id) ?? null);
  }

  /** Who holds `fast_track`, asked through `can()` with each candidate's country. */
  private async priorityOf(
    candidates: readonly DatingProfileFacts[],
  ): Promise<ReadonlyMap<string, boolean>> {
    const answers = new Map<string, boolean>();
    const queue = [...candidates];
    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        // Sequential inside one worker on purpose: the workers are the bound.
        // oxlint-disable-next-line no-await-in-loop
        const decision = await this.resolver.can(
          {
            userId: next.userId,
            audience: 'consumer',
            ...(next.country === null ? {} : { country: next.country }),
          },
          'fast_track',
          { consume: false },
        );
        answers.set(next.userId, decision.allowed);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(PRIORITY_CONCURRENCY, candidates.length) }, () => worker()),
    );
    return answers;
  }
}
