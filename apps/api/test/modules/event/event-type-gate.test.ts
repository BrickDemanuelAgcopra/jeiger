/**
 * P43's first acceptance criterion — **type gating via flags and entitlements**
 * (`EVT-1`: "each type individually flaggable and entitlement-gated").
 *
 * Three layers, asserted through the real code rather than a mock of it:
 *
 * 1. **The selector.** `POST /events` resolves `event.create.<type>` from the
 *    body, for every kind, and never outside its declared `anyOf`.
 * 2. **The pipeline, end to end.** A real `RequiresGuard` in front of a real
 *    `EntitlementResolver`, whose flag step reads **the real flag catalogue**
 *    (`flagsGating`) against a set of switched-on flags. So "the `fundraising`
 *    flag is off" refuses a fundraising event with reason `flag`, and a kind with
 *    no flag is refused only by the plan — which is the claim `EVENT_TYPE_RULES`
 *    makes, tested where it is enforced.
 * 3. **The secondary capabilities.** An online, hybrid or paid event is refused
 *    with the pipeline's own reason when its extra key is missing, even though
 *    the route's kind key was granted.
 */

import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import {
  EVENT_CREATE_FEATURE_KEYS,
  EVENT_TYPE_RULES,
  EVENT_TYPES,
  flagsGating,
  type FeatureKey,
} from '@jeiger/contracts';

import type { EntitlementContext } from '../../../src/modules/entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import {
  REQUIRES_KEY,
  RequiresGuard,
} from '../../../src/modules/entitlement/can/requires.guard.js';
import { EventCapabilities } from '../../../src/modules/event/gating/event-capabilities.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import {
  EVENT_CREATE_GATE,
  EventsController,
} from '../../../src/modules/event/events.controller.js';
import {
  FakeGeo,
  FakeMatrix,
  FakeModes,
  FakeQuotas,
  FakeRbac,
  StepLog,
} from '../entitlement/support/fakes.js';

const USER = 'aaaaaaaa-0000-4000-8000-000000000001';

const CALLER: EntitlementContext = {
  userId: USER,
  audience: 'organizer',
  roles: [],
  country: 'DE',
};

/** A flag step answered from the real catalogue: a key passes when every flag gating it is on. */
class CatalogueFlags {
  readonly on = new Set<string>();

  async allowsFeature(featureKey: FeatureKey): Promise<boolean> {
    return flagsGating(featureKey).every((flag) => this.on.has(flag));
  }
}

/** A plan step that grants exactly these keys. */
function matrixGranting(log: StepLog, granted: readonly FeatureKey[]): FakeMatrix {
  const matrix = new FakeMatrix(log);
  matrix.resolution = { granted: false, limit: null, period: null, planIds: ['plan-1'] };
  for (const key of granted) {
    matrix.byKey.set(key, { granted: true, limit: null, period: null, planIds: ['plan-1'] });
  }
  return matrix;
}

function resolverWith(flags: CatalogueFlags, granted: readonly FeatureKey[]): EntitlementResolver {
  const log = new StepLog();
  return new EntitlementResolver(
    flags as never,
    new FakeGeo(log) as never,
    new FakeModes(log) as never,
    matrixGranting(log, granted) as never,
    new FakeRbac(log) as never,
    new FakeQuotas(log) as never,
  );
}

/** The real guard over a request whose body names a kind. */
async function createAs(
  resolver: EntitlementResolver,
  body: Record<string, unknown>,
): Promise<unknown> {
  const reflector = new Reflector();
  const guard = new RequiresGuard(reflector, resolver);
  const handler = EventsController.prototype.create;
  const request = {
    body,
    user: { id: USER, userType: 'organizer', roles: [] },
    geo: { country: 'DE' },
  };
  const context = {
    getHandler: () => handler,
    getClass: () => EventsController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as never;
  return guard.canActivate(context);
}

async function refusalOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ForbiddenException)
      return (error.getResponse() as { reason?: unknown }).reason;
    if (error instanceof EventRejectedError) return error.details?.['reason'];
    throw error;
  }
  return 'allowed';
}

describe('the selector (EVT-1)', () => {
  it('is what POST /events is decorated with', () => {
    expect(Reflect.getMetadata(REQUIRES_KEY, EventsController.prototype.create)).toBe(
      EVENT_CREATE_GATE,
    );
  });

  it.each(EVENT_TYPES)('resolves event.create.<type> for %s', (type) => {
    const rule = EVENT_TYPE_RULES.find((entry) => entry.type === type);
    expect(EVENT_CREATE_GATE.select({ body: { type } })).toBe(rule?.featureKey);
  });

  it('never chooses outside its declared keys, whatever the body says', () => {
    for (const body of [{ type: 'party' }, { type: 42 }, {}, undefined]) {
      expect(EVENT_CREATE_FEATURE_KEYS).toContain(EVENT_CREATE_GATE.select({ body }));
    }
  });
});

describe('flags and entitlements, through the real guard and resolver', () => {
  it('refuses a kind whose flag is off with reason `flag`, before the plan is asked', async () => {
    const flags = new CatalogueFlags();
    // Granted by the plan, so only the flag can refuse.
    const resolver = resolverWith(flags, ['event.create.fundraising']);

    expect(await refusalOf(() => createAs(resolver, { type: 'fundraising' }))).toBe('flag');

    flags.on.add('fundraising');
    expect(await refusalOf(() => createAs(resolver, { type: 'fundraising' }))).toBe('allowed');
  });

  it.each(EVENT_TYPE_RULES.filter((rule) => rule.flagKey !== null))(
    'gates $type on its own flag, $flagKey',
    async (rule) => {
      const flags = new CatalogueFlags();
      const resolver = resolverWith(flags, [rule.featureKey]);

      expect(await refusalOf(() => createAs(resolver, { type: rule.type }))).toBe('flag');
      flags.on.add(rule.flagKey as string);
      expect(await refusalOf(() => createAs(resolver, { type: rule.type }))).toBe('allowed');
    },
  );

  it('refuses a flag-free kind with reason `plan` when no plan grants it', async () => {
    const resolver = resolverWith(new CatalogueFlags(), []);
    expect(await refusalOf(() => createAs(resolver, { type: 'standard' }))).toBe('plan');
    expect(await refusalOf(() => createAs(resolver, { type: 'meetup' }))).toBe('plan');
  });

  it('lets a flag-free kind through on the plan alone', async () => {
    const resolver = resolverWith(new CatalogueFlags(), ['event.create.standard']);
    expect(await refusalOf(() => createAs(resolver, { type: 'standard' }))).toBe('allowed');
  });

  it('does not let one kind’s grant open another', async () => {
    const flags = new CatalogueFlags();
    flags.on.add('network_events');
    const resolver = resolverWith(flags, ['event.create.standard']);

    expect(await refusalOf(() => createAs(resolver, { type: 'network' }))).toBe('plan');
  });
});

describe('the secondary capabilities (format and price)', () => {
  it.each([
    [{ format: 'online', isPaid: false }, 'event.online'],
    [{ format: 'hybrid', isPaid: false }, 'event.hybrid'],
    [{ format: 'in_person', isPaid: true }, 'event.ticketing'],
  ] as const)('refuses %o without %s, with the pipeline’s own reason', async (attributes, key) => {
    const flags = new CatalogueFlags();
    // `event.hybrid` is also gated by the `hybrid_events` flag, and from P86b
    // `event.ticketing` by `event_ticketing`; switch both on so the plan is what
    // refuses, as the test title says.
    flags.on.add('hybrid_events');
    flags.on.add('event_ticketing');
    const capabilities = new EventCapabilities(resolverWith(flags, []));

    await expect(capabilities.assertAttributes(CALLER, attributes)).rejects.toMatchObject({
      reason: 'capability',
      details: { featureKey: key, reason: 'plan' },
    });

    const granted = new EventCapabilities(resolverWith(flags, [key]));
    await expect(granted.assertAttributes(CALLER, attributes)).resolves.toBeUndefined();
  });

  it('asks nothing of an in-person free event', async () => {
    const capabilities = new EventCapabilities(resolverWith(new CatalogueFlags(), []));
    await expect(
      capabilities.assertAttributes(CALLER, { format: 'in_person', isPaid: false }),
    ).resolves.toBeUndefined();
  });

  it('refuses a hybrid event with `flag` while the hybrid_events flag is off', async () => {
    const capabilities = new EventCapabilities(
      resolverWith(new CatalogueFlags(), ['event.hybrid']),
    );
    await expect(
      capabilities.assertAttributes(CALLER, { format: 'hybrid', isPaid: false }),
    ).rejects.toMatchObject({ details: { reason: 'flag' } });
  });
});

describe('the venue (P44 · EVT-4)', () => {
  it('refuses to bind a venue without venue.book, with the pipeline’s own reason', async () => {
    const capabilities = new EventCapabilities(resolverWith(new CatalogueFlags(), []));
    await expect(capabilities.assertVenueBooking(CALLER, ['c-restaurant'])).rejects.toMatchObject({
      reason: 'capability',
      details: { featureKey: 'venue.book', reason: 'plan' },
    });

    const granted = new EventCapabilities(resolverWith(new CatalogueFlags(), ['venue.book']));
    await expect(granted.assertVenueBooking(CALLER, ['c-restaurant'])).resolves.toBeUndefined();
  });

  it('refuses with `mode` when the venue’s category may not host events', async () => {
    const log = new StepLog();
    const modes = new FakeModes(log);
    modes.eligibleResult = false;
    const resolver = new EntitlementResolver(
      new CatalogueFlags() as never,
      new FakeGeo(log) as never,
      modes as never,
      matrixGranting(log, ['venue.book']) as never,
      new FakeRbac(log) as never,
      new FakeQuotas(log) as never,
    );

    await expect(
      new EventCapabilities(resolver).assertVenueBooking(CALLER, ['c-dentist']),
    ).rejects.toMatchObject({ details: { reason: 'mode' } });
  });
});

describe('the other gated routes', () => {
  it('spends events.per_month on publish, and gates copy and AI on their own keys', () => {
    expect(Reflect.getMetadata(REQUIRES_KEY, EventsController.prototype.publish)).toBe(
      'events.per_month',
    );
    expect(Reflect.getMetadata(REQUIRES_KEY, EventsController.prototype.copy)).toBe(
      EVENT_CREATE_GATE,
    );
    expect(Reflect.getMetadata(REQUIRES_KEY, EventsController.prototype.aiGenerate)).toBe(
      'event.ai_generate',
    );
  });
});
