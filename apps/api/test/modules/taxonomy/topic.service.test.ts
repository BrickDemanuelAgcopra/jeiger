/**
 * Topics, their limits and the merge tool (`TAX-2`).
 *
 * **The merge is the P16 acceptance criterion** — "topic merge test re-points
 * references" — and it is the operation in this module that can silently
 * destroy data, so it is tested from four directions:
 *
 * 1. **Every reference moves**, and none is lost.
 * 2. **A reference the target already had is de-duplicated and *counted***,
 *    because "we silently dropped four of your references" is precisely what a
 *    merge tool must not do quietly.
 * 3. **The source survives as a `merged` row naming its target**, which is what
 *    makes "a stored `topic_id` always resolves" true.
 * 4. **A second merge follows the chain**, so a reference never ends up two
 *    hops from a live topic.
 *
 * The SQL itself — the `ON CONFLICT` on the re-point, the CHECK that ties
 * `status = 'merged'` to `merged_into_id` — is asserted against a real
 * PostgreSQL in `test/integration/taxonomy.integration.test.ts`. What is here
 * is the decision layer: which merges are refused, what is reported, and what
 * the limits do.
 */

import { describe, expect, it } from 'vitest';
import { FindOperator, type DataSource, type EntityManager } from 'typeorm';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { TopicRow } from '../../../src/modules/taxonomy/entities/topic.entity.js';
import {
  TopicLimitExceededError,
  TopicMergeRefusedError,
  TopicNotAssignableError,
  TopicNotFoundError,
  TopicService,
  TopicSlugTakenError,
} from '../../../src/modules/taxonomy/topics/topic.service.js';
import type { TaxonomyEvents } from '../../../src/modules/taxonomy/taxonomy.events.js';
import { FakeConfigStore, RecordingAudit, RecordingTaxonomyEvents } from './support/fakes.js';

const MUSIC = 'cccccccc-0000-4000-8000-000000000001';
const LIVE_MUSIC = 'cccccccc-0000-4000-8000-000000000002';
const GIGS = 'cccccccc-0000-4000-8000-000000000003';
const EVENT_A = 'eeeeeeee-0000-4000-8000-00000000000a';
const EVENT_B = 'eeeeeeee-0000-4000-8000-00000000000b';

interface Assignment {
  topicId: string;
  entityType: 'event' | 'group';
  entityId: string;
  position: number;
}

/**
 * An in-memory stand-in for `topics` and `topic_assignments`.
 *
 * It implements exactly the four operations the service uses plus the raw
 * re-point statement, including `ON CONFLICT DO NOTHING` — which is the
 * behaviour the de-duplication count is derived from, so a fake that quietly
 * allowed a duplicate would make the assertion meaningless.
 */
class FakeStore {
  readonly topics = new Map<string, TopicRow>();
  assignments: Assignment[] = [];

  addTopic(id: string, name: string, overrides: Partial<TopicRow> = {}): TopicRow {
    const row = Object.assign(new TopicRow(), {
      id,
      name,
      slug: name.toLowerCase().replaceAll(' ', '-'),
      description: null,
      status: 'active' as const,
      mergedIntoId: null,
      updatedBy: null,
      createdAt: new Date('2026-09-08T00:00:00.000Z'),
      updatedAt: new Date('2026-09-08T00:00:00.000Z'),
      ...overrides,
    });
    this.topics.set(id, row);
    return row;
  }

  assign(topicId: string, entityId: string, position = 0): void {
    this.assignments.push({ topicId, entityType: 'event', entityId, position });
  }

  asDataSource(): DataSource {
    const repositoryFor = (target: unknown): unknown => {
      if (target === TopicRow) {
        return {
          find: async ({ where }: { where?: { status?: FindOperator<string> } } = {}) => {
            // `In([...])` arrives as a `FindOperator`; its values are public.
            const wanted = where?.status?.value;
            return [...this.topics.values()].filter(
              (row) => wanted === undefined || wanted.includes(row.status),
            );
          },
          findOne: async ({ where }: { where: { id?: string; slug?: string } }) => {
            if (where.id !== undefined) return this.topics.get(where.id) ?? null;
            return [...this.topics.values()].find((row) => row.slug === where.slug) ?? null;
          },
          create: (row: Partial<TopicRow>) => Object.assign(new TopicRow(), row),
          save: async (row: TopicRow) => {
            const id = row.id ?? `generated-${String(this.topics.size)}`;
            const saved = Object.assign(new TopicRow(), row, {
              id,
              createdAt: row.createdAt ?? new Date(),
              updatedAt: new Date(),
            });
            this.topics.set(id, saved);
            return saved;
          },
          update: async (where: { id: string }, changes: Partial<TopicRow>) => {
            const row = this.topics.get(where.id);
            if (row !== undefined) Object.assign(row, changes);
          },
        };
      }

      return {
        find: async ({ where }: { where: { entityType: string; entityId: string } }) =>
          this.assignments
            .filter(
              (item) => item.entityType === where.entityType && item.entityId === where.entityId,
            )
            .toSorted((left, right) => left.position - right.position),
        count: async ({ where }: { where: { topicId: string } }) =>
          this.assignments.filter((item) => item.topicId === where.topicId).length,
        delete: async (where: { topicId?: string; entityType?: string; entityId?: string }) => {
          this.assignments = this.assignments.filter((item) => {
            if (where.topicId !== undefined) return item.topicId !== where.topicId;
            return !(item.entityType === where.entityType && item.entityId === where.entityId);
          });
        },
        insert: async (rows: Assignment[]) => {
          this.assignments.push(...rows);
        },
      };
    };

    const manager = {
      getRepository: repositoryFor,
      // The re-point statement, including its `ON CONFLICT DO NOTHING`.
      query: async (_sql: string, parameters: unknown[]) => {
        const [sourceId, targetId] = parameters as [string, string];
        const moved: { entity_id: string }[] = [];

        for (const item of this.assignments.filter((row) => row.topicId === sourceId)) {
          const clash = this.assignments.some(
            (row) =>
              row.topicId === targetId &&
              row.entityType === item.entityType &&
              row.entityId === item.entityId,
          );
          if (clash) continue;

          this.assignments.push({ ...item, topicId: targetId });
          moved.push({ entity_id: item.entityId });
        }

        return moved;
      },
    } as unknown as EntityManager;

    return {
      getRepository: repositoryFor,
      transaction: async <T>(work: (manager: EntityManager) => Promise<T>) => work(manager),
    } as unknown as DataSource;
  }
}

interface Harness {
  readonly service: TopicService;
  readonly store: FakeStore;
  readonly config: FakeConfigStore;
  readonly events: RecordingTaxonomyEvents;
  readonly audit: RecordingAudit;
}

function harness(): Harness {
  const store = new FakeStore();
  const config = new FakeConfigStore();
  const events = new RecordingTaxonomyEvents();
  const audit = new RecordingAudit();

  const service = new TopicService(
    store.asDataSource(),
    config as unknown as ConfigStore,
    audit as unknown as AuditService,
    events as unknown as TaxonomyEvents,
  );

  return { service, store, config, events, audit };
}

describe('the merge tool', () => {
  it('re-points every reference and loses none', async () => {
    // Criterion 1, and the acceptance criterion in one assertion.
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');
    store.assign(LIVE_MUSIC, EVENT_A);
    store.assign(LIVE_MUSIC, EVENT_B);

    const result = await service.merge(LIVE_MUSIC, MUSIC, 'duplicates', 'admin-1');

    expect(result.reassigned).toBe(2);
    expect(result.deduplicated).toBe(0);
    expect(store.assignments).toHaveLength(2);
    expect(store.assignments.every((item) => item.topicId === MUSIC)).toBe(true);
    expect(store.assignments.map((item) => item.entityId).toSorted()).toEqual(
      [EVENT_A, EVENT_B].toSorted(),
    );
  });

  it('de-duplicates a reference the target already had, and counts it', async () => {
    // Criterion 2. The event ends up with one row, and the operator is told.
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');
    store.assign(MUSIC, EVENT_A);
    store.assign(LIVE_MUSIC, EVENT_A);
    store.assign(LIVE_MUSIC, EVENT_B);

    const result = await service.merge(LIVE_MUSIC, MUSIC, null, 'admin-1');

    expect(result.reassigned).toBe(1);
    expect(result.deduplicated).toBe(1);
    expect(store.assignments.filter((item) => item.entityId === EVENT_A)).toHaveLength(1);
    expect(store.assignments).toHaveLength(2);
  });

  it('leaves the source resolvable, naming what absorbed it', async () => {
    // Criterion 3 — the whole reason nothing is deleted.
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');

    await service.merge(LIVE_MUSIC, MUSIC, null, 'admin-1');

    const source = store.topics.get(LIVE_MUSIC);
    expect(source?.status).toBe('merged');
    expect(source?.mergedIntoId).toBe(MUSIC);
    await expect(service.resolve(LIVE_MUSIC)).resolves.toMatchObject({ id: MUSIC });
  });

  it('follows the chain when the target has itself been merged', async () => {
    // Criterion 4. Without this a reference is two hops from a live topic and
    // every reader needs a loop.
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');
    store.addTopic(GIGS, 'Gigs');
    store.assign(GIGS, EVENT_A);

    await service.merge(LIVE_MUSIC, MUSIC, null, 'admin-1');
    const result = await service.merge(GIGS, LIVE_MUSIC, null, 'admin-1');

    expect(result.target.id).toBe(MUSIC);
    expect(store.topics.get(GIGS)?.mergedIntoId).toBe(MUSIC);
    expect(store.assignments[0]?.topicId).toBe(MUSIC);
  });

  it('audits the merge with what it moved, and announces it', async () => {
    const { service, store, audit, events } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');
    store.assign(LIVE_MUSIC, EVENT_A);

    await service.merge(LIVE_MUSIC, MUSIC, 'duplicates', 'admin-1');

    const entry = audit.rows.find((row) => row.action === 'taxonomy.topic.merge');
    expect(entry?.entityId).toBe(LIVE_MUSIC);
    expect(entry?.after).toMatchObject({ reassigned: 1, deduplicated: 0, reason: 'duplicates' });
    expect(events.published.at(-1)).toMatchObject({
      action: 'taxonomy.topic.merge',
      detail: { mergedIntoId: MUSIC, reassigned: 1 },
    });
  });

  it('refuses a self-merge, a second merge and a cycle', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');

    await expect(service.merge(MUSIC, MUSIC, null, null)).rejects.toBeInstanceOf(
      TopicMergeRefusedError,
    );

    await service.merge(LIVE_MUSIC, MUSIC, null, null);
    // The source has already been folded away.
    await expect(service.merge(LIVE_MUSIC, MUSIC, null, null)).rejects.toBeInstanceOf(
      TopicMergeRefusedError,
    );
    // …and merging the target into it would make a cycle.
    await expect(service.merge(MUSIC, LIVE_MUSIC, null, null)).rejects.toBeInstanceOf(
      TopicMergeRefusedError,
    );
  });

  it('refuses a merge naming a topic that does not exist', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');

    await expect(service.merge(LIVE_MUSIC, MUSIC, null, null)).rejects.toBeInstanceOf(
      TopicNotFoundError,
    );
  });
});

describe('assignment and its limits', () => {
  it('enforces the configured event limit, which TAX-2 states as five', async () => {
    const { service, store, config } = harness();
    for (let index = 0; index < 6; index += 1) {
      store.addTopic(`topic-${String(index)}`, `Topic ${String(index)}`);
    }

    await expect(
      service.assign('event', EVENT_A, ['topic-0', 'topic-1', 'topic-2', 'topic-3', 'topic-4']),
    ).resolves.toHaveLength(5);

    await expect(
      service.assign('event', EVENT_A, [
        'topic-0',
        'topic-1',
        'topic-2',
        'topic-3',
        'topic-4',
        'topic-5',
      ]),
    ).rejects.toBeInstanceOf(TopicLimitExceededError);

    expect(config.reads).toContain('taxonomy.max_topics_per_event');
  });

  it('reads the group limit from its own key, so the two can differ', async () => {
    const { service, store, config } = harness();
    config.set('taxonomy.max_topics_per_group', 1);
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');

    await expect(service.assign('group', EVENT_A, [MUSIC, LIVE_MUSIC])).rejects.toBeInstanceOf(
      TopicLimitExceededError,
    );
    expect(config.reads).toContain('taxonomy.max_topics_per_group');
  });

  it('resolves a merged id and counts the result once', async () => {
    // Two ids that merged into one topic are one topic; counting them twice
    // would refuse a set that is within the limit.
    const { service, store, config } = harness();
    config.set('taxonomy.max_topics_per_event', 1);
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');
    await service.merge(LIVE_MUSIC, MUSIC, null, null);

    const assigned = await service.assign('event', EVENT_A, [MUSIC, LIVE_MUSIC]);
    expect(assigned.map((topic) => topic.id)).toEqual([MUSIC]);
  });

  it('refuses to attach a disabled topic', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music', { status: 'disabled' });

    await expect(service.assign('event', EVENT_A, [MUSIC])).rejects.toBeInstanceOf(
      TopicNotAssignableError,
    );
  });

  it('replaces the whole set rather than adding to it', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');

    await service.assign('event', EVENT_A, [MUSIC]);
    await service.assign('event', EVENT_A, [LIVE_MUSIC]);

    await expect(service.assignedTo('event', EVENT_A)).resolves.toMatchObject([{ id: LIVE_MUSIC }]);
  });

  it('returns the assignments in the order they were attached', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');

    await service.assign('event', EVENT_A, [LIVE_MUSIC, MUSIC]);
    await expect(service.assignedTo('event', EVENT_A)).resolves.toMatchObject([
      { id: LIVE_MUSIC },
      { id: MUSIC },
    ]);
  });

  it('clears an entity’s topics without touching the table twice', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    await service.assign('event', EVENT_A, [MUSIC]);

    await expect(service.assign('event', EVENT_A, [])).resolves.toEqual([]);
    await expect(service.assignedTo('event', EVENT_A)).resolves.toEqual([]);
  });
});

describe('the rest of the surface', () => {
  it('hides merged rows from the default listing and shows them on request', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');
    await service.merge(LIVE_MUSIC, MUSIC, null, null);

    await expect(service.list()).resolves.toMatchObject([{ id: MUSIC }]);
    await expect(service.list(true)).resolves.toHaveLength(2);
  });

  it('creates a topic, defaulting its state and description', async () => {
    const { service, events } = harness();

    const created = await service.create({ name: 'Live music', slug: 'live-music' }, 'admin-1');
    expect(created).toMatchObject({ status: 'active', description: null, mergedIntoId: null });
    expect(events.published.at(0)?.action).toBe('taxonomy.topic.create');
  });

  it('refuses a slug another topic already holds, on create and on edit', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');
    store.addTopic(LIVE_MUSIC, 'Live music');

    await expect(
      service.create({ name: 'Music again', slug: 'music' }, null),
    ).rejects.toBeInstanceOf(TopicSlugTakenError);
    await expect(service.update(LIVE_MUSIC, { slug: 'music' }, null)).rejects.toBeInstanceOf(
      TopicSlugTakenError,
    );
    // Keeping its own slug is not a clash.
    await expect(service.update(LIVE_MUSIC, { slug: 'live-music' }, null)).resolves.toMatchObject({
      slug: 'live-music',
    });
  });

  it('writes only the fields an edit sent, and announces it', async () => {
    const { service, store, events } = harness();
    store.addTopic(MUSIC, 'Music', { description: 'Anything with a tune' });

    const updated = await service.update(MUSIC, { status: 'disabled' }, 'admin-1');
    expect(updated).toMatchObject({ status: 'disabled', description: 'Anything with a tune' });

    const cleared = await service.update(MUSIC, { description: null }, null);
    expect(cleared.description).toBeNull();
    expect(events.published.at(-1)?.action).toBe('taxonomy.topic.update');
  });

  it('refuses to read or edit a topic that does not exist', async () => {
    const { service } = harness();

    await expect(service.get(MUSIC)).rejects.toBeInstanceOf(TopicNotFoundError);
    await expect(service.update(MUSIC, { name: 'x' }, null)).rejects.toBeInstanceOf(
      TopicNotFoundError,
    );
    await expect(service.resolve(MUSIC)).rejects.toBeInstanceOf(TopicNotFoundError);
  });

  it('resolves a live topic to itself', async () => {
    const { service, store } = harness();
    store.addTopic(MUSIC, 'Music');

    await expect(service.resolve(MUSIC)).resolves.toMatchObject({ id: MUSIC });
  });

  it('answers nothing for an entity that carries no topics', async () => {
    const { service } = harness();
    await expect(service.assignedTo('group', EVENT_A)).resolves.toEqual([]);
  });
});
