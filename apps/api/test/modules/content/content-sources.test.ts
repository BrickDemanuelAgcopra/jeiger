/**
 * The small content seams other modules read or run: the staging media seed,
 * the §34 analytics source, `REVIEW_EXCERPTS`, and the two event publishers
 * (which log and never throw).
 */

import { describe, expect, it, vi } from 'vitest';

import {
  SEED_MEDIA_UPLOADER_KIND,
  SEED_PRODUCT_MEDIA_KIND,
} from '../../../src/modules/business/staging-seed.contributor.js';
import { ContentAnalyticsSource } from '../../../src/modules/content/analytics/content-analytics.source.js';
import { CollectionEvents } from '../../../src/modules/content/collections/collection.events.js';
import type { CollectionRow } from '../../../src/modules/content/collections/entities/collection.entity.js';
import { MediaStagingSeedContributor } from '../../../src/modules/content/media/staging-seed.contributor.js';
import type { ReviewRow } from '../../../src/modules/content/reviews/entities/review.entity.js';
import { ReviewEvents } from '../../../src/modules/content/reviews/review.events.js';
import { ReviewExcerptsSource } from '../../../src/modules/content/reviews/review-excerpts.source.js';

function ledger(products: Record<string, string>) {
  return {
    keysOf: (kind: string) => (kind === SEED_PRODUCT_MEDIA_KIND ? Object.keys(products) : []),
    get: (kind: string, key: string) =>
      kind === SEED_PRODUCT_MEDIA_KIND ? (products[key] ?? '') : `uploader-of-${key}`,
  };
}

describe('MediaStagingSeedContributor', () => {
  it('registers itself after the business seed and needs its two kinds', () => {
    const registry = { register: vi.fn() };
    const contributor = new MediaStagingSeedContributor(registry as never, {} as never);
    contributor.onModuleInit();
    expect(registry.register).toHaveBeenCalledWith(contributor);
    expect(contributor.name).toBe('content.media');
    expect(contributor.order).toBe(80);
    expect(contributor.needs).toEqual([SEED_PRODUCT_MEDIA_KIND, SEED_MEDIA_UPLOADER_KIND]);
  });

  it('writes nothing when the business seed produced no products', async () => {
    const dataSource = { query: vi.fn() };
    const contributor = new MediaStagingSeedContributor({} as never, dataSource as never);
    expect(await contributor.seed(ledger({}) as never)).toEqual({ written: { media: 0 } });
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('upserts one tuple per product and counts only the rows it created', async () => {
    const dataSource = {
      query: vi.fn(async () => [{ created: true }, { created: false }]),
    };
    const contributor = new MediaStagingSeedContributor({} as never, dataSource as never);

    const outcome = await contributor.seed(ledger({ p1: 'm1', p2: 'm2' }) as never);

    expect(outcome.written).toEqual({ media: 1 });
    expect(Object.keys(outcome.deferred ?? {})).toEqual(['media objects']);
    const [sql, values] = dataSource.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('$12');
    expect(values).toHaveLength(12);
    expect(values[0]).toBe('m1');
    expect(values[1]).toBe('p1');
    expect(JSON.parse(values[2] as string)).toMatchObject({
      thumb: { width: 320, height: 400, key: 'staging-seed/product/m1/thumb.webp' },
      large: { width: 2048 },
    });
    expect(values[5]).toBe('uploader-of-m1');
  });
});

describe('ContentAnalyticsSource', () => {
  it('registers under content and counts reviews for the reviewed subject', async () => {
    const registry = { register: vi.fn() };
    const dataSource = {
      query: vi.fn(async (_sql: string, _values: unknown[]) => [
        { entity_type: 'business', entity_id: 'b', value: '2' },
        { entity_type: 'group', entity_id: 'g', value: '1' },
        { entity_type: 'product', entity_id: 'p', value: '4' },
      ]),
    };
    const source = new ContentAnalyticsSource(registry as never, dataSource as never);
    source.onModuleInit();
    const registered = registry.register.mock.calls[0]?.[0] as {
      name: string;
      factsFor: (from: Date, until: Date) => Promise<unknown[]>;
    };
    expect(registered.name).toBe('content');

    const from = new Date('2026-01-01T00:00:00Z');
    const until = new Date('2026-01-02T00:00:00Z');
    const facts = (await registered.factsFor(from, until)) as {
      metric: string;
      subjectType: string;
      subjectId: string | null;
      value: number;
    }[];

    expect(dataSource.query.mock.calls[0]?.[1]).toEqual([from, until]);
    expect(facts.every((fact) => fact.metric === 'reviews.created')).toBe(true);
    const business = facts.find((f) => f.subjectType === 'business');
    const group = facts.find((f) => f.subjectType === 'group');
    expect(business).toMatchObject({ subjectId: 'b', value: 2 });
    expect(group).toMatchObject({ subjectId: 'g', value: 1 });
    expect(facts.some((f) => f.subjectId === 'p')).toBe(false);
  });
});

describe('ReviewExcerptsSource', () => {
  it('asks for nothing for a non-positive limit', async () => {
    const reviews = { list: vi.fn() };
    expect(
      await new ReviewExcerptsSource(reviews as never).excerptsFor('business', 'b', 0),
    ).toEqual([]);
    expect(reviews.list).not.toHaveBeenCalled();
  });

  it('reads the page’s own order with text and drops blank rows', async () => {
    const reviews = {
      list: vi.fn(async () => [
        { id: 'r1', text: 'Lovely' },
        { id: 'r2', text: null },
        { id: 'r3', text: '   ' },
      ]),
    };
    expect(
      await new ReviewExcerptsSource(reviews as never).excerptsFor('business', 'b', 3),
    ).toEqual([{ reviewId: 'r1', text: 'Lovely' }]);
    expect(reviews.list).toHaveBeenCalledWith({
      entityType: 'business',
      entityId: 'b',
      sort: 'default',
      hasText: true,
      limit: 3,
      offset: 0,
    });
  });
});

describe('event publishers', () => {
  const collection = {
    id: 'c',
    ownerId: 'o',
    kind: 'custom',
    visibility: 'public',
  } as CollectionRow;
  const review = {
    id: 'r',
    userId: 'u',
    entityType: 'business',
    entityId: 'b',
    rating: 5,
    text: null,
  } as ReviewRow;

  it('publishes collection.updated with the change and visibility', async () => {
    const bus = { publish: vi.fn(async () => undefined) };
    await new CollectionEvents(bus as never).updated(collection, 'item_added', 'actor');
    expect(bus.publish).toHaveBeenCalledWith({
      name: 'collection.updated',
      actor: { type: 'user', id: 'actor' },
      subject: { type: 'collection', id: 'c' },
      payload: {
        change: 'item_added',
        collectionId: 'c',
        ownerId: 'o',
        kind: 'custom',
        visibility: 'public',
      },
    });
  });

  it('publishes review.created saying whether there are words', async () => {
    const bus = { publish: vi.fn(async (_event: unknown) => undefined) };
    await new ReviewEvents(bus as never).created(review);
    expect(bus.publish.mock.calls[0]?.[0]).toMatchObject({
      name: 'review.created',
      payload: { reviewId: 'r', entityId: 'b', rating: 5, hasText: false },
    });
  });

  it.each([new Error('down'), 'down'])(
    'never throws when the publish fails (%s)',
    async (failure) => {
      const bus = {
        publish: vi.fn(async () => {
          throw failure;
        }),
      };
      await expect(
        new CollectionEvents(bus as never).updated(collection, 'deleted', 'a'),
      ).resolves.toBeUndefined();
      await expect(new ReviewEvents(bus as never).created(review)).resolves.toBeUndefined();
    },
  );
});
