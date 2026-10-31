/**
 * `GET /products/:productId/events` — "Events with this product" (TASK-132b ·
 * `HOME-8`).
 *
 * The store is asked for one row more than the page, published only, with the
 * participant-only kinds excluded; every row of the page is asked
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

const PRODUCT = 'bbbbbbbb-1320-4000-8000-000000000001';
const VIEWER = 'aaaaaaaa-1320-4000-8000-000000000002';

const row = (n: number): EventRow =>
  ({
    id: `cccccccc-1320-4000-8000-00000000000${n}`,
    type: 'meetup',
    status: 'published',
    title: `Meetup ${n}`,
    startsAt: new Date('2030-06-01T17:00:00.000Z'),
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
    await controller.list(as(null), params, { limit: 2, after: row(9).id });
    expect(forProduct).toHaveBeenCalledWith({
      productId: PRODUCT,
      after: row(9).id,
      limit: 3,
      excludedTypes: UNINDEXED_EVENT_TYPES,
    });
  });

  it('answers the page as summaries, with the last id when there is more', async () => {
    const { controller } = build([row(1), row(2), row(3)]);
    const page = await controller.list(as(null), params, { limit: 2 });
    expect(page.items.map((item) => item.id)).toEqual([row(1).id, row(2).id]);
    expect(page.items[0]).not.toHaveProperty('description');
    expect(page.nextAfter).toBe(row(2).id);
  });

  it('ends the walk when the store has nothing beyond the page', async () => {
    const { controller } = build([row(1), row(2)]);
    expect((await controller.list(as(null), params, { limit: 2 })).nextAfter).toBeNull();
  });

  it('drops what this viewer may not see, and still says there is more', async () => {
    const { controller, canView } = build([row(1), row(2), row(3)], new Set([row(2).id]));
    const page = await controller.list(as(VIEWER), params, { limit: 2 });
    expect(page.items.map((item) => item.id)).toEqual([row(1).id]);
    expect(page.nextAfter).toBe(row(2).id);
    expect(canView).toHaveBeenCalledWith(VIEWER, row(1));
    // The row past the page is not asked about: it is the next page's.
    expect(canView).toHaveBeenCalledTimes(2);
  });

  it('refuses a keyset that is not an id, and a limit out of range', async () => {
    expect(await errors({ after: 'nope' })).toEqual(['after']);
    expect(await errors({ limit: '0' })).toEqual(['limit']);
    expect(await errors({ limit: '101' })).toEqual(['limit']);
    expect(await errors({ limit: '12', after: row(1).id })).toEqual([]);
  });
});
