/**
 * `taxonomy.updated` — the one event this module publishes.
 *
 * Two properties, and the second is the one that matters at 3am:
 *
 * 1. **One name, with `subject.type` saying which table moved.** A consumer
 *    that reindexes categories and a consumer that revalidates navigation
 *    subscribe to the same stream and filter; six event names would be six
 *    subscriptions doing one thing.
 * 2. **A failed publish is logged and never thrown.** The change is committed
 *    by the time this runs, so the API's answer is already correct; a lost
 *    event costs a stale index entry until the next reindex, not a wrong write.
 *    The trade `PlanService` and `FlagsService` both make.
 */

import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import { TAXONOMY_AUDIT_ACTIONS } from '../../../src/modules/taxonomy/taxonomy.constants.js';
import { TaxonomyEvents } from '../../../src/modules/taxonomy/taxonomy.events.js';

function harness(options: { fail?: boolean } = {}): {
  events: TaxonomyEvents;
  published: unknown[];
} {
  const published: unknown[] = [];

  const bus = {
    async publish(input: unknown) {
      if (options.fail === true) throw new Error('the stream is unreachable');
      published.push(input);
      return { envelope: {}, streamId: '1-0' };
    },
  } as unknown as EventBusPublisher;

  return { events: new TaxonomyEvents(bus), published };
}

describe('the taxonomy event', () => {
  it('names the table in the subject and the verb in the payload', async () => {
    const { events, published } = harness();

    await events.publish({
      entityType: 'category',
      entityId: 'cat-1',
      action: TAXONOMY_AUDIT_ACTIONS.categoryCreate,
      actorId: 'admin-1',
      detail: { kind: 'business' },
    });

    expect(published.at(0)).toEqual({
      name: 'taxonomy.updated',
      actor: { type: 'admin', id: 'admin-1' },
      subject: { type: 'category', id: 'cat-1' },
      payload: {
        action: 'taxonomy.category.create',
        entityType: 'category',
        entityId: 'cat-1',
        kind: 'business',
      },
    });
  });

  it('attributes a change with no acting admin to the system', async () => {
    // A seeder, a migration or a worker has no user; `actor` is never a lie.
    const { events, published } = harness();

    await events.publish({ entityType: 'topic', entityId: 't-1', action: 'x', actorId: null });

    expect(published.at(0)).toMatchObject({ actor: { type: 'system' } });
  });

  it('carries no detail when a change has none', async () => {
    const { events, published } = harness();

    await events.publish({ entityType: 'topic', entityId: 't-1', action: 'x', actorId: null });

    expect(published.at(0)).toMatchObject({
      payload: { action: 'x', entityType: 'topic', entityId: 't-1' },
    });
  });

  it('logs a failed publish and resolves anyway', async () => {
    // Property 2. The change is already committed.
    const { events } = harness({ fail: true });
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(
      events.publish({ entityType: 'category', entityId: 'cat-1', action: 'x', actorId: null }),
    ).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});
