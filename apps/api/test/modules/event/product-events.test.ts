/**
 * `GET /products/:productId/events` — "Events with this product" (TASK-132b ·
 * `HOME-8`).
 *
 * The store is asked for one row more than the page, published only, with the
 * participant-only kinds excluded, from the decoded cursor at this request's
 * clock; `nextAfter` is the last row's cursor, its bucket the row's at that
 * clock (q1293, the owner's ruling). Every row of the page is asked
 * `EventAccess.canView` for this viewer, and the ones refused are dropped
 * without ending the walk. The SQL and the real visibility are the integration
 * suite's (`product-events.integration.test.ts`).
 */

import { describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UNINDEXED_EVENT_TYPES } from '@jeiger/contracts';

import type { EventRow } from '../../../src/modules/event/entities/event.entity.js';
import {
  ProductEventsController,
  ProductEventsQueryDto,
} from '../../../src/modules/event/product-events.controller.js';
import { decodeCursor, encodeCursor } from '../../../src/modules/event/product-events.cursor.js';

const PRODUCT = 'bbbbbbbb-1320-4000-8000-000000000001';
const VIEWER = 'aaaaaaaa-1320-4000-8000-000000000002';

const SOON = new Date('2030-06-01T17:00:00.000Z');
const LONG_AGO = new Date('2020-06-01T17:00:00.000Z');

const row = (n: number, startsAt: Date = SOON): EventRow =>
  ({
    id: `cccccccc-1320-4000-8000-00000000000${n}`,
    type: 'meetup',
    status: 'published',
    title: `Meetup ${n}`,
    startsAt,
    durationMin: 90,
    timezone: 'Europe/London',
    format: 'in_person',
    isPaid: false,
    description: 'Not on the summary',
  }) as unknown as EventRow;

function build(rows: readonly EventRow[], hidden: ReadonlySet<string> = new Set()) {
  const forProduct = vi.fn(async () => [...rows]);
  const canView = vi.fn(async (_viewer: string | null, event: EventRow) => !hidden.has(event.id));
  const controller = new ProductEventsController({ forProduct } as never, { canView } as never);
  return { controller, forProduct, canView };
}

const as = (id: string | null) => (id === null ? {} : { user: { id } }) as never;
const params = { productId: PRODUCT };

/** The query fields class-validator refuses. */
const errors = async (query: Record<string, unknown>): Promise<string[]> =>
  (await validate(plainToInstance(ProductEventsQueryDto, query))).map((error) => error.property);

describe('the events themed on a product', () => {
  it('asks for one row more than the page, never an unindexed kind, from the keyset', async () => {
    const { controller, forProduct } = build([]);
    const after = `p.${String(LONG_AGO.getTime())}.${row(9).id}`;
    await controller.list(as(null), params, { limit: 2, after });
    expect(forProduct).toHaveBeenCalledWith({
      productId: PRODUCT,
      after: { bucket: 'past', startsAt: LONG_AGO, id: row(9).id },
      limit: 3,
      now: expect.any(Date),
      excludedTypes: UNINDEXED_EVENT_TYPES,
    });
  });

  it('answers the page as summaries, with the last row’s cursor when there is more', async () => {
    const { controller } = build([row(1), row(2), row(3)]);
    const page = await controller.list(as(null), params, { limit: 2 });
    expect(page.items.map((item) => item.id)).toEqual([row(1).id, row(2).id]);
    expect(page.items[0]).not.toHaveProperty('description');
    expect(page.nextAfter).toBe(`u.${String(SOON.getTime())}.${row(2).id}`);
  });

  it('puts a last row that has started in the past bucket', async () => {
    const { controller } = build([row(1), row(2, LONG_AGO), row(3, LONG_AGO)]);
    const page = await controller.list(as(null), params, { limit: 2 });
    expect(page.nextAfter).toBe(`p.${String(LONG_AGO.getTime())}.${row(2).id}`);
  });

  it('ends the walk when the store has nothing beyond the page', async () => {
    const { controller } = build([row(1), row(2)]);
    expect((await controller.list(as(null), params, { limit: 2 })).nextAfter).toBeNull();
  });

  it('drops what this viewer may not see, and still says there is more', async () => {
    const { controller, canView } = build([row(1), row(2), row(3)], new Set([row(2).id]));
    const page = await controller.list(as(VIEWER), params, { limit: 2 });
    expect(page.items.map((item) => item.id)).toEqual([row(1).id]);
    expect(page.nextAfter).toBe(`u.${String(SOON.getTime())}.${row(2).id}`);
    expect(canView).toHaveBeenCalledWith(VIEWER, row(1));
    // The row past the page is not asked about: it is the next page's.
    expect(canView).toHaveBeenCalledTimes(2);
  });

  it('refuses a keyset this API did not write, and a limit out of range', async () => {
    expect(await errors({ after: 'nope' })).toEqual(['after']);
    expect(await errors({ after: row(1).id })).toEqual(['after']);
    expect(await errors({ after: `x.1.${row(1).id}` })).toEqual(['after']);
    expect(await errors({ limit: '0' })).toEqual(['limit']);
    expect(await errors({ limit: '101' })).toEqual(['limit']);
    expect(await errors({ limit: '12', after: `u.1.${row(1).id}` })).toEqual([]);
  });
});

describe('the product events cursor', () => {
  it('reads back what it wrote, in both buckets', () => {
    for (const bucket of ['upcoming', 'past'] as const) {
      const cursor = { bucket, startsAt: SOON, id: row(1).id };
      expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    }
  });

  it('reads nothing it did not write', () => {
    expect(decodeCursor(row(1).id)).toBeNull();
    expect(decodeCursor(`u.12.34.${row(1).id}`)).toBeNull();
  });
});
