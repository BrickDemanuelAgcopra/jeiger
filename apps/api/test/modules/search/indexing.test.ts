/**
 * The document registry, the index mapping, change-data capture and the
 * reindex (PDD §11).
 *
 * Four things that have to be right for search to be *correct* rather than
 * merely fast, and none of them needs a cluster to assert:
 *
 * - **The registry** is the seam that keeps `modules/search` out of five other
 *   modules' tables. An index nobody claims has to be inert rather than an
 *   error, because `group`, `event` and `people` have no source until P42, P43
 *   and P65 — and it has to *say so once*, because a source that failed to
 *   register would otherwise look identical.
 * - **The mapping** is `dynamic: 'strict'` with three deliberate exceptions.
 *   The exceptions are the whole of PDD §11's "admin-added attributes become
 *   filterable without code changes"; the strictness is what makes a source
 *   writing an unexpected field fail loudly rather than have it guessed at.
 * - **CDC** must delete as readily as it writes, and must acknowledge — rather
 *   than retry forever — the two cases that are not failures.
 * - **The reindex** must be idempotent and must not delete a document that
 *   change-data capture wrote while it was running. Those two are the
 *   acceptance criteria, and the second is the subtle one.
 */

import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { SearchCdcConsumer } from '../../../src/modules/search/cdc/search-cdc.consumer.js';
import { SearchDocumentRegistry } from '../../../src/modules/search/index/document-source.registry.js';
import {
  buildAnalysis,
  buildMappings,
  buildSettings,
} from '../../../src/modules/search/index/index-settings.js';
import { ReindexService } from '../../../src/modules/search/reindex/reindex.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { SearchIndexService } from '../../../src/modules/search/index/search-index.service.js';
import {
  BUSINESS,
  FakeDocumentSource,
  FakeSearchConfig,
  FakeSearchIndex,
  OTHER_BUSINESS,
  searchDocument,
} from './support/fakes.js';

/** A review id, for the P22 handler below. */
const REVIEW = '00000000-0000-4000-8000-0000000000ff';

const envelope = (name: DomainEventEnvelope['name'], id: string): DomainEventEnvelope => ({
  id: '00000000-0000-4000-8000-000000000001',
  version: 1,
  occurredAt: '2026-09-10T12:00:00.000Z',
  name,
  actor: { type: 'system' },
  subject: { type: 'business', id },
  payload: null,
});

describe('SearchDocumentRegistry', () => {
  it('answers with the source a module registered', () => {
    const registry = new SearchDocumentRegistry();
    const source = new FakeDocumentSource('business', []);

    registry.register(source);

    expect(registry.sourceFor('business')).toBe(source);
    expect(registry.registered()).toEqual(['business']);
  });

  it('is inert for an index nobody claims, and says so exactly once', () => {
    // `group`, `event` and `people` have no source until P42, P43 and P65.
    // Silence would hide a source that *failed* to register, which looks the
    // same from here; a line per event would drown the log.
    const registry = new SearchDocumentRegistry();
    const logged = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    expect(registry.sourceFor('group')).toBeUndefined();
    expect(registry.sourceFor('group')).toBeUndefined();

    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it('warns when two modules claim one index', () => {
    // The second would silently win and half the index would come from each.
    const registry = new SearchDocumentRegistry();
    const warned = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    registry.register(new FakeDocumentSource('business', []));
    registry.register(new FakeDocumentSource('business', []));

    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
  });
});

describe('the index mapping', () => {
  const vector = { enabled: false, dimension: null };

  it('is strict, with three deliberate exceptions', () => {
    const mappings = buildMappings({ synonyms: [], vector }) as {
      dynamic: string;
      dynamic_templates: Record<string, { path_match: string; mapping: { type: string } }>[];
    };

    expect(mappings.dynamic).toBe('strict');
    expect(
      mappings.dynamic_templates.map((template) => Object.values(template)[0]?.path_match),
    ).toEqual(['attributes.bool.*', 'attributes.terms.*', 'attributes.number.*']);
  });

  it('maps opening hours as a range field, which is what makes open-now a term query', () => {
    const properties = (
      buildMappings({ synonyms: [], vector }) as {
        properties: Record<string, { type: string }>;
      }
    ).properties;

    expect(properties.openWindows).toEqual({ type: 'date_range' });
    expect(properties.temporaryClosures).toEqual({ type: 'date_range' });
    expect(properties.location).toEqual({ type: 'geo_point' });
  });

  it('omits the synonym filter entirely when there are none', () => {
    // An empty synonym filter is the kind of edge case an analyzer is entitled
    // to reject, and a rejected analyzer takes every search with it.
    const analysis = buildAnalysis([]) as {
      filter?: unknown;
      analyzer: Record<string, { filter: string[] }>;
    };

    expect(analysis.filter).toBeUndefined();
    expect(analysis.analyzer.jeiger_text_search?.filter).toEqual(['lowercase', 'asciifolding']);
  });

  it('puts synonyms in the search analyzer only, and tolerates a bad rule', () => {
    // Search-time, so "tea" finds a document indexed as "chai" without the
    // document having been reindexed with both words. `lenient` is the second
    // layer under `SearchSynonymsSchema`.
    const analysis = buildAnalysis(['tea, chai']) as {
      filter: Record<string, { type: string; lenient: boolean }>;
      analyzer: Record<string, { filter: string[] }>;
    };

    expect(analysis.filter.jeiger_synonyms).toMatchObject({
      type: 'synonym_graph',
      lenient: true,
    });
    expect(analysis.analyzer.jeiger_text?.filter).not.toContain('jeiger_synonyms');
    expect(analysis.analyzer.jeiger_text_search?.filter).toContain('jeiger_synonyms');
  });

  it('adds the vector field only when a dimension has been chosen', () => {
    // `index-template.runner.ts`'s recorded position: a default here would fix
    // an embedding width before the model that produces it has been chosen.
    const off = buildMappings({ synonyms: [], vector }) as { properties: Record<string, unknown> };
    expect(off.properties.embedding).toBeUndefined();
    expect(buildSettings({ synonyms: [], vector })).not.toHaveProperty('index.knn');

    const on = buildMappings({
      synonyms: [],
      vector: { enabled: true, dimension: 768 },
    }) as { properties: Record<string, unknown> };
    // OpenSearch's type. `dense_vector` is Elasticsearch's name and does not
    // exist on this cluster. `space_type` is stated rather than defaulted: the
    // default is `l2`, which on unnormalised embeddings ranks partly by vector
    // *magnitude* — a longer listing looking more or less relevant for reasons
    // that have nothing to do with what it says.
    expect(on.properties.embedding).toEqual({
      type: 'knn_vector',
      dimension: 768,
      space_type: 'cosinesimil',
    });
    // P83b: the fingerprint that lets a reindex skip an embedding it has
    // already paid for. It travels with the vector, so a mapping that has one
    // and not the other could never reuse anything.
    expect(on.properties.embeddingHash).toEqual({ type: 'keyword', index: false });
    expect(off.properties.embeddingHash).toBeUndefined();
    expect(
      buildSettings({ synonyms: [], vector: { enabled: true, dimension: 768 } }),
    ).toMatchObject({ 'index.knn': true });
  });
});

describe('SearchCdcConsumer', () => {
  let registry: SearchDocumentRegistry;
  let index: FakeSearchIndex;
  let config: FakeSearchConfig;
  let consumer: SearchCdcConsumer;

  beforeEach(() => {
    registry = new SearchDocumentRegistry();
    index = new FakeSearchIndex();
    config = new FakeSearchConfig();
    consumer = new SearchCdcConsumer(
      registry,
      index as unknown as SearchIndexService,
      config as unknown as ConfigStore,
    );
  });

  it('writes the document its owner builds', async () => {
    registry.register(new FakeDocumentSource('business', [searchDocument()]));

    await consumer.onBusinessUpdated(envelope('business.updated', BUSINESS));

    expect(index.upserts).toHaveLength(1);
    expect(index.upserts[0]?.document.id).toBe(BUSINESS);
  });

  it('deletes when the owner answers null', async () => {
    // One value for "unpublished", "archived", "made private" and "gone" —
    // telling them apart would mean this module knowing what each module's
    // states mean.
    registry.register(new FakeDocumentSource('business', [], new Set([BUSINESS])));

    await consumer.onBusinessUpdated(envelope('business.updated', BUSINESS));

    expect(index.removals).toEqual([{ index: 'business', id: BUSINESS }]);
    expect(index.upserts).toHaveLength(0);
  });

  it('takes the id from the envelope subject, not from the payload', async () => {
    // A payload gaining a field cannot break the indexer; a subject *is* the
    // entity that changed.
    const source = new FakeDocumentSource('business', [searchDocument({ id: OTHER_BUSINESS })]);
    registry.register(source);

    await consumer.onBusinessUpdated(envelope('business.updated', OTHER_BUSINESS));

    expect(source.loads).toEqual([[OTHER_BUSINESS]]);
  });

  it('does nothing when the administrator turned the index off', async () => {
    registry.register(new FakeDocumentSource('business', [searchDocument()]));
    config.set('search.index_rules', {
      business: false,
      product: true,
      group: true,
      event: true,
      people: false,
    });

    await consumer.onBusinessUpdated(envelope('business.updated', BUSINESS));

    // Acknowledged, not retried: an event dropped because its index is disabled
    // must not be redelivered forever, and a reindex is what repopulates.
    expect(index.upserts).toHaveLength(0);
    expect(index.removals).toHaveLength(0);
  });

  it('does nothing for an index with no registered source', async () => {
    await consumer.onGroupUpdated(envelope('group.updated', BUSINESS));
    expect(index.upserts).toHaveLength(0);
  });

  it('lets a write failure out, so the message is redelivered', async () => {
    // The opposite of the fire-and-forget rule the *publishers* follow: a lost
    // publish costs a stale document until the next reindex, while a swallowed
    // consume costs the same staleness with nothing recording that it happened.
    registry.register(new FakeDocumentSource('business', [searchDocument()]));
    index.upsert = async () => {
      throw new Error('mapping rejected the document');
    };

    await expect(
      consumer.onBusinessUpdated(envelope('business.updated', BUSINESS)),
    ).rejects.toThrow('mapping rejected');
  });

  it('subscribes to all five CDC streams, including the three with no publisher yet', async () => {
    // A consumer group is created at the position the stream is at when it is
    // created, so subscribing on the day groups ship would miss every group
    // created before that.
    for (const method of [
      'onBusinessUpdated',
      'onProductUpdated',
      'onGroupUpdated',
      'onEventPublished',
      'onProfileUpdated',
      'onModeChanged',
      'onSubscriptionChanged',
      'onDatingPreferencesUpdated',
    ] as const) {
      expect(typeof consumer[method]).toBe('function');
    }
  });

  /*
   * P65 · `DATE-2`. Three account-scoped events move a candidate document
   * without a profile write. Each is routed to `people` with the account as
   * the subject, whether the publisher put it in the subject or the payload.
   */
  describe('account-scoped events for people_index', () => {
    const PERSON = '00000000-0000-4000-8000-0000000000aa';
    const asUser = (
      name: DomainEventEnvelope['name'],
      payload: DomainEventEnvelope['payload'],
    ): DomainEventEnvelope => ({
      ...envelope(name, PERSON),
      subject: { type: 'user', id: PERSON },
      payload,
    });

    it('reindexes the person when Date Mode changes', async () => {
      const source = new FakeDocumentSource('people', [
        searchDocument({ id: PERSON, entityType: 'people' }),
      ]);
      registry.register(source);

      await consumer.onModeChanged(
        asUser('user.mode_changed', { userId: PERSON, mode: 'dating', enabled: false }),
      );

      expect(source.loads).toEqual([[PERSON]]);
      expect(index.upserts[0]?.document.id).toBe(PERSON);
    });

    it('ignores a mode that is not dating', async () => {
      const source = new FakeDocumentSource('people', [searchDocument({ id: PERSON })]);
      registry.register(source);

      await consumer.onModeChanged(
        asUser('user.mode_changed', { userId: PERSON, mode: 'travel', enabled: true }),
      );

      expect(source.loads).toEqual([]);
    });

    it('reindexes the person on a plan change, reading the account from the payload when the subject is not the user', async () => {
      const source = new FakeDocumentSource('people', [], new Set([PERSON]));
      registry.register(source);

      await consumer.onSubscriptionChanged({
        ...envelope('subscription.changed', 'sub-1'),
        subject: { type: 'subscription', id: '00000000-0000-4000-8000-0000000000bb' },
        payload: { userId: PERSON },
      });

      expect(source.loads).toEqual([[PERSON]]);
      expect(index.removals).toEqual([{ index: 'people', id: PERSON }]);
    });

    it('reindexes the person when their dating filters change', async () => {
      const source = new FakeDocumentSource('people', [searchDocument({ id: PERSON })]);
      registry.register(source);

      await consumer.onDatingPreferencesUpdated(
        asUser('dating.preferences_updated', { userId: PERSON }),
      );

      expect(source.loads).toEqual([[PERSON]]);
    });

    it('does nothing, and does not throw, for an event naming no account', async () => {
      const source = new FakeDocumentSource('people', [searchDocument({ id: PERSON })]);
      registry.register(source);

      await expect(
        consumer.onSubscriptionChanged({
          ...envelope('subscription.changed', 'sub-1'),
          subject: { type: 'subscription', id: '00000000-0000-4000-8000-0000000000bb' },
          payload: { userId: 42 },
        }),
      ).resolves.toBeUndefined();
      expect(source.loads).toEqual([]);
    });
  });

  /*
   * P22 · `REV-1`. The sixth subscription, and the only one whose subject is
   * not the thing to reindex: a review's subject is the review, and the
   * document that has to be rewritten belongs to what it is about.
   */
  describe('review.created', () => {
    /** The envelope `ReviewEvents` actually publishes. */
    const reviewCreated = (entityType: unknown, entityId: unknown): DomainEventEnvelope => ({
      ...envelope('review.created', REVIEW),
      subject: { type: 'review', id: REVIEW },
      payload: { reviewId: REVIEW, entityType, entityId, rating: 4, hasText: false },
    });

    it('reindexes the entity named in the payload, not the review', async () => {
      const source = new FakeDocumentSource('business', [searchDocument()]);
      registry.register(source);

      await consumer.onReviewCreated(reviewCreated('business', BUSINESS));

      expect(source.loads).toEqual([[BUSINESS]]);
      expect(index.upserts[0]?.document.id).toBe(BUSINESS);
    });

    it('does nothing for a review entity that is not a search index', async () => {
      // `group` becomes one at P42. Until then a review of one acknowledges and
      // writes nothing, which is the same answer a disabled index gives.
      registry.register(new FakeDocumentSource('business', [searchDocument()]));

      await consumer.onReviewCreated(reviewCreated('group', BUSINESS));

      expect(index.upserts).toHaveLength(0);
      expect(index.removals).toHaveLength(0);
    });

    it('does nothing, and does not throw, for a payload that names no entity', async () => {
      // A malformed payload is a bug in a publisher, not a reason to dead-letter
      // a message nothing can ever act on.
      registry.register(new FakeDocumentSource('business', [searchDocument()]));

      await expect(
        consumer.onReviewCreated(reviewCreated(undefined, BUSINESS)),
      ).resolves.toBeUndefined();
      await expect(
        consumer.onReviewCreated(reviewCreated('business', 42)),
      ).resolves.toBeUndefined();
      expect(index.upserts).toHaveLength(0);
    });

    it('lets a write failure out, like every other CDC handler', async () => {
      registry.register(new FakeDocumentSource('business', [searchDocument()]));
      index.upsert = async () => {
        throw new Error('mapping rejected the document');
      };

      await expect(consumer.onReviewCreated(reviewCreated('business', BUSINESS))).rejects.toThrow(
        'mapping rejected',
      );
    });
  });
});

describe('ReindexService', () => {
  let registry: SearchDocumentRegistry;
  let index: FakeSearchIndex;
  let config: FakeSearchConfig;
  let reindex: ReindexService;

  beforeEach(() => {
    registry = new SearchDocumentRegistry();
    index = new FakeSearchIndex();
    config = new FakeSearchConfig();
    reindex = new ReindexService(
      registry,
      index as unknown as SearchIndexService,
      config as unknown as ConfigStore,
      // P83b: the reindex clears the embedder's refusal before it walks, so a
      // run that follows an outage asks the vendor again. Only `begin()` is
      // reached from here; the embedding itself happens inside `bulk`.
      { begin: () => undefined } as never,
    );
  });

  it('writes every document, then sweeps what it did not write', async () => {
    registry.register(
      new FakeDocumentSource(
        'business',
        [searchDocument(), searchDocument({ id: OTHER_BUSINESS })],
        new Set(['gone']),
      ),
    );
    index.sweptCount = 3;

    const outcome = await reindex.reindex('business', 'run-1');

    expect(outcome).toMatchObject({ indexed: 2, removed: 1, swept: 3, runId: 'run-1' });
    expect(index.bulks[0]?.runId).toBe('run-1');
    expect(index.sweeps).toHaveLength(1);
  });

  it('refreshes before sweeping, or the sweep would delete what it just wrote', async () => {
    registry.register(new FakeDocumentSource('business', [searchDocument()]));

    await reindex.reindex('business', 'run-1');

    expect(index.refreshes).toEqual(['business']);
  });

  it('scopes the sweep to documents written before the run started', async () => {
    // The property that makes a rebuild safe to run live: a CDC write that
    // landed mid-run carries no stamp but a later `indexedAt`, and it is the
    // newest truth about that entity.
    registry.register(new FakeDocumentSource('business', [searchDocument()]));
    const before = new Date();

    await reindex.reindex('business', 'run-1');

    const sweep = index.sweeps[0];
    expect(sweep?.before.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(sweep?.before.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('writes the same documents on a second run', async () => {
    // The acceptance criterion, at the level a unit test can assert it: nothing
    // accumulates, because a document is written by id and the sweep is a
    // difference rather than an increment.
    registry.register(new FakeDocumentSource('business', [searchDocument()]));

    await reindex.reindex('business', 'run-1');
    await reindex.reindex('business', 'run-2');

    expect(index.bulks).toHaveLength(2);
    expect(index.bulks[0]?.documents).toEqual(index.bulks[1]?.documents);
  });

  it('gives each run a distinct id when none is supplied', async () => {
    // Two runs sharing an id would sweep each other's work.
    registry.register(new FakeDocumentSource('business', [searchDocument()]));

    const first = await reindex.reindex('business');
    const second = await reindex.reindex('business');

    expect(first.runId).not.toBe(second.runId);
  });

  it('skips a disabled index without emptying it', async () => {
    // An administrator turning a type off wants it to stop appearing; turning
    // it back on should not require a data recovery.
    registry.register(new FakeDocumentSource('business', [searchDocument()]));
    config.set('search.index_rules', {
      business: false,
      product: true,
      group: true,
      event: true,
      people: false,
    });

    expect(await reindex.reindex('business')).toMatchObject({ skipped: 'disabled' });
    expect(index.bulks).toHaveLength(0);
    expect(index.sweeps).toHaveLength(0);
  });

  it('skips an index with no source, and says which', async () => {
    expect(await reindex.reindex('group')).toMatchObject({ skipped: 'no_source' });
  });

  it('prepares the indexes before rebuilding them all', async () => {
    // The one thing a rebuild triggered from a console has to recover from: an
    // index an operator deleted.
    registry.register(new FakeDocumentSource('business', [searchDocument()]));

    const outcomes = await reindex.reindexAll(['business']);

    expect(index.ensured).toBe(1);
    // And puts no template: the indexer's OpenSearch user is refused that
    // (TASK-108n), so only the migration job may.
    expect(index.templatesPut).toBe(0);
    expect(outcomes).toHaveLength(1);
  });

  it('re-expands the listings whose horizon is running out', async () => {
    registry.register(new FakeDocumentSource('business', [searchDocument()]));
    index.hits = {
      total: 1,
      hits: [{ id: BUSINESS, index: 'b', score: null, sort: null, source: {}, highlight: {} }],
    };

    expect(await reindex.refreshOpenWindows()).toBe(1);
    // Rebuilt from the source rather than patched in place, so a schedule
    // edited while the horizon was still valid is picked up here too.
    expect(index.bulks[0]?.documents[0]?.id).toBe(BUSINESS);
    expect(index.bulks[0]?.runId).toBeUndefined();
  });

  it('does nothing when no listing is close to its horizon', async () => {
    registry.register(new FakeDocumentSource('business', [searchDocument()]));
    expect(await reindex.refreshOpenWindows()).toBe(0);
    expect(index.bulks).toHaveLength(0);
  });
});
