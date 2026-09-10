/**
 * A restricted account cannot create an event — `TS-2`, PDD §6 step 3
 * (P25 · TASK-025).
 *
 * TASK-025's fourth acceptance criterion, **"restricted user cannot create
 * events (`can()` deny)"**, asserted through the *real* `EntitlementResolver`
 * rather than through the hook alone. That matters for two reasons:
 *
 * - it proves the denial arrives with PDD §6's `mode` reason and **no
 *   `upgradePath`**, which is the whole argument for putting a restriction at
 *   step 3: an account restricted for harassment must not be shown a prompt to
 *   buy something;
 * - it proves the restriction is checked *before* the plan step, so a free
 *   account and a paying one are refused identically and for the same reason.
 *
 * The resolver's other five steps are stubbed to allow, because this file is
 * about step 3; `test/modules/entitlement` owns the order of the six.
 */

import { describe, expect, it } from 'vitest';

import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import { ModeEligibilityRegistry } from '../../../src/modules/entitlement/mode/mode-eligibility.registry.js';
import { RestrictionEligibilityHook } from '../../../src/modules/trust/enforcement/restriction-eligibility.hook.js';
import { RestrictionService } from '../../../src/modules/trust/enforcement/restriction.service.js';
import { CAROL, FakeRestrictionStore, MODERATOR } from './support/trust-fakes.js';

/** Every step but `mode`, answering yes. */
function permissivePipeline(modes: ModeEligibilityRegistry) {
  const flags = { allowsFeature: async () => true } as never;
  const geo = { eligible: async () => ({ eligible: true }) } as never;
  const matrix = {
    resolveKey: async () => ({ granted: true, limit: null, period: null, upgradePath: undefined }),
  } as never;
  const rbac = { allows: () => true } as never;
  const quotas = {
    peek: async () => ({ allowed: true, limit: null, remaining: null, resetsAt: null }),
    consume: async () => ({ allowed: true, limit: null, remaining: null, resetsAt: null }),
    release: async () => undefined,
  } as never;

  return new EntitlementResolver(flags, geo, modes, matrix, rbac, quotas);
}

async function build(options: { restricted?: 'messaging' | 'event_creation' } = {}) {
  const store = new FakeRestrictionStore();
  const restrictions = new RestrictionService(store as never);
  const modes = new ModeEligibilityRegistry();
  const hook = new RestrictionEligibilityHook(modes, restrictions);
  hook.onModuleInit();

  if (options.restricted !== undefined) {
    await store.impose({
      userId: CAROL,
      kind: options.restricted,
      caseId: null,
      reason: 'Harassment, repeated.',
      imposedBy: MODERATOR,
      expiresAt: null,
    });
  }

  return { store, restrictions, modes, resolver: permissivePipeline(modes) };
}

const CONTEXT = { userId: CAROL, audience: 'consumer' } as const;

describe('the restriction hook in the PDD §6 pipeline', () => {
  it('claims the two event-creation keys and nothing else', async () => {
    const { modes } = await build();

    expect(modes.modesGating('event.create.date')).toContain('restriction');
    expect(modes.modesGating('event.create.meetup')).toContain('restriction');
    // A DM is not a feature key and a charge is not a capability the pipeline
    // resolves — both are answered by the `RESTRICTIONS` port instead.
    expect(modes.modesGating('dm.unlimited')).not.toContain('restriction');
    expect(modes.modesGating('gift.send')).not.toContain('restriction');
  });

  it('denies event creation with reason `mode` and no upgrade path', async () => {
    const { resolver } = await build({ restricted: 'event_creation' });

    const decision = await resolver.can(CONTEXT, 'event.create.date');

    expect(decision.allowed).toBe(false);
    // PDD §6 closes `DENY_REASONS`, and step 3 is the step whose refusal is not
    // an upselling opportunity.
    expect(decision).toMatchObject({ allowed: false, reason: 'mode' });
    expect(decision).not.toHaveProperty('upgradePath');
  });

  it('denies the Meetup key as well, because §31 restricts event creation', async () => {
    const { resolver } = await build({ restricted: 'event_creation' });

    expect((await resolver.can(CONTEXT, 'event.create.meetup')).allowed).toBe(false);
  });

  it('leaves an unrestricted account alone', async () => {
    const { resolver } = await build();

    expect((await resolver.can(CONTEXT, 'event.create.date')).allowed).toBe(true);
  });

  it('does not let a messaging restriction stop event creation', async () => {
    const { resolver } = await build({ restricted: 'messaging' });

    // The map is read in one direction — from `RESTRICTION_GATES` — so a kind
    // gates exactly the keys the catalogue says and no others.
    expect((await resolver.can(CONTEXT, 'event.create.date')).allowed).toBe(true);
  });

  it('lets a logged-out caller through, because a visitor is not a restricted account', async () => {
    const { resolver } = await build({ restricted: 'event_creation' });

    // `can()` answers for logged-out visitors deciding whether to render a
    // button. The plan step refuses them a line later, with the reason that is
    // actually true.
    expect(await resolver.can({}, 'event.create.date')).toMatchObject({
      allowed: false,
      reason: 'plan',
    });
  });

  it('stops denying the moment the restriction lapses', async () => {
    const { store, resolver } = await build();
    await store.impose({
      userId: CAROL,
      kind: 'event_creation',
      caseId: null,
      reason: 'Spam events.',
      imposedBy: MODERATOR,
      expiresAt: new Date(Date.now() - 1000),
    });

    // Expiry is a predicate in the read rather than a sweep, so there is no
    // window in which a lapsed restriction still applies.
    expect((await resolver.can(CONTEXT, 'event.create.date')).allowed).toBe(true);
  });

  it('stops denying the moment a moderator lifts it', async () => {
    const { store, restrictions, resolver } = await build({ restricted: 'event_creation' });
    expect((await resolver.can(CONTEXT, 'event.create.date')).allowed).toBe(false);

    await restrictions.lift(CAROL, 'event_creation', MODERATOR);

    // No cache in front of the read, precisely so a lift cannot outlive itself
    // by a TTL.
    expect((await resolver.can(CONTEXT, 'event.create.date')).allowed).toBe(true);
    expect(store.rows[0]?.liftedAt).toBeInstanceOf(Date);
  });
});

describe('the RESTRICTIONS port', () => {
  it('answers the two kinds the pipeline cannot', async () => {
    const { restrictions } = await build({ restricted: 'messaging' });

    expect(await restrictions.isRestricted(CAROL, 'messaging')).toBe(true);
    expect(await restrictions.isRestricted(CAROL, 'event_creation')).toBe(false);
  });

  it('fails closed: an unreachable store restricts everything', async () => {
    const { store, restrictions, resolver } = await build();
    store.broken = true;

    /*
     * The opposite of `SOCIAL_GRAPH`, and deliberately so: a blocked pair
     * leaking through an outage costs one unwanted message, while a restriction
     * leaking through is the platform failing to enforce a decision it made
     * about somebody who was harming people. The cost is that an outage stops
     * event creation for everybody — loudly, rather than silently.
     */
    expect(await restrictions.isRestricted(CAROL, 'messaging')).toBe(true);
    expect(await restrictions.isRestricted(CAROL, 'payments_frozen')).toBe(true);
    expect((await resolver.can(CONTEXT, 'event.create.date')).allowed).toBe(false);
  });
});
