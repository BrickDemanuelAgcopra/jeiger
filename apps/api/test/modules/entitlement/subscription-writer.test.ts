/**
 * `SubscriptionWriterService` and `PlanInForceService` — the two entitlement
 * ports `modules/commerce` writes and reads through.
 *
 * The writer's rule worth a test per arm: **announce only what moved**. A
 * provider's housekeeping delivery that changes nothing an entitlement reads
 * must not drop the subscriber's cache, and a failed announcement never undoes
 * a committed write. `planInForce` answers the live subscription first and the
 * first listed audience's default after it, in the list's order.
 */

import { describe, expect, it, vi } from 'vitest';
import type { ProviderSubscriptionState } from '@jeiger/contracts';

import { PlanInForceService } from '../../../src/modules/entitlement/subscriptions/plan-in-force.service.js';
import { SubscriptionWriterService } from '../../../src/modules/entitlement/subscriptions/subscription-writer.service.js';
import { argOf } from '../monetization/support/mock-args.js';

const USER = '0d0d0d0d-0000-4000-8000-000000000001';

const STATE: ProviderSubscriptionState = {
  userId: USER,
  planId: 'plan-premium',
  status: 'active',
  renewsAt: '2026-10-01T00:00:00.000Z',
  endsAt: null,
  store: 'web',
  externalId: 'sub_1',
};

interface Existing {
  id: string;
  userId: string;
  planId: string;
  status: string;
  renewsAt: Date | null;
  endsAt: Date | null;
}

function build(existing: Existing | null = null) {
  const manager = {
    findOne: vi.fn(async () => existing),
    create: vi.fn((_target: unknown, value: object) => ({ id: 'sub-new', ...value })),
    save: vi.fn(async (value: object) => value),
    update: vi.fn(async () => ({ affected: 1 })),
  };
  const dataSource = {
    transaction: async (work: (m: typeof manager) => Promise<unknown>) => work(manager),
  };
  const events = { publish: vi.fn(async () => undefined) };
  return {
    writer: new SubscriptionWriterService(dataSource as never, events as never),
    manager,
    events,
  };
}

const EXISTING: Existing = {
  id: 'sub-1',
  userId: USER,
  planId: 'plan-premium',
  status: 'active',
  renewsAt: new Date('2026-10-01T00:00:00.000Z'),
  endsAt: null,
};

describe('SubscriptionWriterService.project', () => {
  it('creates a subscription it has not seen and announces it', async () => {
    const h = build();
    expect(await h.writer.project(STATE)).toEqual({
      subscriptionId: 'sub-new',
      outcome: 'created',
    });
    expect(argOf(h.manager.create, 0, 1)).toMatchObject({
      renewsAt: new Date('2026-10-01T00:00:00.000Z'),
      endsAt: null,
    });
    expect(h.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'subscription.changed', payload: { userId: USER } }),
    );
  });

  it('fixes the listing an add-on was bought for, and names it in the announcement', async () => {
    // TASK-324 · the matrix drops that listing's entry on this payload.
    const SHOP = '55555555-5555-4555-8555-555555555555';
    const h = build();
    await h.writer.project({ ...STATE, businessId: SHOP });
    expect(argOf(h.manager.create, 0, 1)).toMatchObject({ businessId: SHOP });
    expect(h.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { userId: USER, businessId: SHOP } }),
    );

    // An account plan is written with no listing.
    const account = build();
    await account.writer.project(STATE);
    expect(argOf(account.manager.create, 0, 1)).toMatchObject({ businessId: null });
  });

  it('writes and announces nothing when nothing an entitlement reads moved', async () => {
    const h = build(EXISTING);
    expect((await h.writer.project(STATE)).outcome).toBe('unchanged');
    expect(h.manager.update).not.toHaveBeenCalled();
    expect(h.events.publish).not.toHaveBeenCalled();
  });

  it('updates when the status, plan or either instant moved', async () => {
    const variants: ProviderSubscriptionState[] = [
      { ...STATE, status: 'grace' },
      { ...STATE, planId: 'plan-pro' },
      { ...STATE, renewsAt: null },
      { ...STATE, renewsAt: '2026-11-01T00:00:00.000Z' },
      { ...STATE, endsAt: '2026-11-01T00:00:00.000Z' },
    ];
    for (const state of variants) {
      const h = build(EXISTING);
      // oxlint-disable-next-line no-await-in-loop -- one harness per variant.
      expect((await h.writer.project(state)).outcome).toBe('updated');
      expect(h.events.publish).toHaveBeenCalledOnce();
    }
  });

  it('logs rather than throws when the announcement fails', async () => {
    const h = build();
    h.events.publish.mockRejectedValueOnce(new Error('bus down'));
    expect((await h.writer.project(STATE)).outcome).toBe('created');
    h.events.publish.mockRejectedValueOnce('bus down');
    expect((await h.writer.project(STATE)).outcome).toBe('created');
  });
});

describe('SubscriptionWriterService.endByExternalId', () => {
  const ENDS = new Date('2026-09-30T00:00:00.000Z');

  it('answers null for a subscription it does not hold', async () => {
    const h = build();
    expect(await h.writer.endByExternalId('web', 'sub_x', ENDS)).toBeNull();
    expect(h.events.publish).not.toHaveBeenCalled();
  });

  it('leaves an already-ended subscription alone', async () => {
    for (const status of ['cancelled', 'expired']) {
      const h = build({ ...EXISTING, status });
      // oxlint-disable-next-line no-await-in-loop
      expect(await h.writer.endByExternalId('web', 'sub_1', ENDS)).toEqual({
        subscriptionId: 'sub-1',
        outcome: 'unchanged',
      });
      expect(h.manager.update).not.toHaveBeenCalled();
    }
  });

  it('cancels a live one and announces it', async () => {
    const h = build(EXISTING);
    expect((await h.writer.endByExternalId('web', 'sub_1', ENDS))?.outcome).toBe('updated');
    expect(h.manager.update).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'sub-1' },
      { status: 'cancelled', endsAt: ENDS },
    );
    expect(h.events.publish).toHaveBeenCalledOnce();
  });
});

/** One `plans` row as the add-on read selects it: active, business, naming no add-ons. */
function row(id: string, extra: object = {}) {
  return {
    id,
    audience: 'business',
    status: 'active',
    is_default: false,
    addons_json: [],
    ...extra,
  };
}

function buildPlanInForceService(answers: unknown[][]) {
  const query = vi.fn(async () => answers.shift() ?? []);
  const matrix = { planGrants: vi.fn(async () => true) };
  return {
    service: new PlanInForceService({ query } as never, matrix as never),
    query,
    matrix,
  };
}

describe('PlanInForceService', () => {
  it('asks the matrix whether a plan grants a feature', async () => {
    const h = buildPlanInForceService([]);
    expect(await h.service.grantsFeature('p', 'event.create.meetup')).toBe(true);
    expect(h.matrix.planGrants).toHaveBeenCalledWith('p', 'event.create.meetup');
  });

  it('answers null for no audience without a query', async () => {
    const h = buildPlanInForceService([]);
    expect(await h.service.planInForce(USER, [])).toBeNull();
    expect(h.query).not.toHaveBeenCalled();
  });

  it('answers the live subscription first, with the instant passed through', async () => {
    const h = buildPlanInForceService([[{ plan_id: 'plan-premium' }]]);
    const at = new Date('2026-09-01T00:00:00.000Z');
    expect(await h.service.planInForce(USER, ['consumer'], at)).toBe('plan-premium');
    expect(argOf(h.query, 0, 1)).toEqual([USER, ['consumer'], at]);
  });

  it('falls back to the first listed audience that has a default', async () => {
    const h = buildPlanInForceService([
      [],
      [
        { id: 'free-business', audience: 'business' },
        { id: 'free-consumer', audience: 'consumer' },
      ],
    ]);
    expect(await h.service.planInForce(USER, ['consumer', 'business'])).toBe('free-consumer');
    expect(argOf(h.query, 0, 1)).toEqual([USER, ['consumer', 'business'], null]);
  });

  it('answers null when no audience has a default', async () => {
    const h = buildPlanInForceService([[], [{ id: 'x', audience: 'organizer' }]]);
    expect(await h.service.planInForce(USER, ['consumer'])).toBeNull();
  });

  it('names as listing add-ons the active plans an active plan lists, never the default', async () => {
    const h = buildPlanInForceService([
      [
        row('free', { is_default: true, addons_json: ['branded', 'free', 'retired', 'draft'] }),
        row('pro', { addons_json: ['enhanced'] }),
        row('branded'),
        row('enhanced'),
        row('retired', { status: 'retired' }),
        row('unlisted'),
        // Named only by a plan that is not on sale.
        row('old-pro', { status: 'retired', addons_json: ['orphan'] }),
        row('orphan'),
      ],
    ]);
    expect(await h.service.listingAddOnPlanIds('business')).toEqual(['branded', 'enhanced']);
    expect(argOf(h.query, 0, 1)).toEqual(['business']);
  });

  it('reads a plan’s audience, null for an unknown plan', async () => {
    expect(
      await buildPlanInForceService([[{ audience: 'business' }]]).service.audienceOf('p'),
    ).toBe('business');
    expect(await buildPlanInForceService([[]]).service.audienceOf('p')).toBeNull();
  });
});
