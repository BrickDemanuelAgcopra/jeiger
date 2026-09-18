/**
 * `'snooze'` in `CandidateVisibilityRegistry` — a snoozed dater's
 * `people_index` document is kept and marked `searchable: false`, so the
 * index itself refuses to return them (P71 · `DATE-7`; feature map §15
 * "Snooze Mode … exclusion rules"; ADR-079).
 *
 * The index is the first of two layers: a document is only rewritten when
 * `dating.visibility_changed` reaches the CDC consumer, so between a snooze
 * and its reindex — and in a candidate page cached before either — the
 * candidate engine filters again at read time from the same table. A timed
 * snooze that lapses is reindexed by the `snooze-end` job's event.
 *
 * Incognito is **not** here: it hides a person from everyone except the
 * people they liked, which is a per-viewer answer an index document cannot
 * give. The engine decides it at read time.
 *
 * Registered only where the registry exists — the indexer's
 * `DatingIndexModule` — and failing the registry's way: a throw hides
 * everyone it was asked about.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { CandidateVisibilityRegistry } from '../index/candidate-visibility.registry.js';
import { DatingVisibilityStore } from './dating-visibility.store.js';

@Injectable()
export class SnoozeVisibilityContributor implements OnModuleInit {
  constructor(
    private readonly registry: CandidateVisibilityRegistry,
    private readonly store: DatingVisibilityStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'snooze',
      hiddenAmong: async (userIds) => this.hiddenAmong(userIds),
    });
  }

  async hiddenAmong(userIds: readonly string[], now = new Date()): Promise<ReadonlySet<string>> {
    const { snoozed } = await this.store.hiddenCandidatesAmong(userIds, now);
    return snoozed;
  }
}
