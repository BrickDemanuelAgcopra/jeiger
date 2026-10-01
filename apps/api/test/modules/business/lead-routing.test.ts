/**
 * TASK-101b — **routing rules** (P101b · `ADS-3`; ADR-142 §1), the acceptance.
 *
 * The real `LeadRoutingService` with the real `RbacService` and scope-parent
 * registry (so "may this person work this listing's inbox now" is the ladder
 * at the organization or a location group, exactly as a request would ask
 * it), an in-memory organization store, an in-memory routing store holding
 * the "routed once" UNIQUE key, and recording doubles of the plan, the
 * notifications and the listing facts. Each rule and the fallback against
 * fixtures; a lead routed once; a location that left is never routed to.
 */

import type { LeadRoutingInput, LeadRoutingSource } from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { OrganizationScopeParents } from '../../../src/modules/business/organizations/organization-contributors.js';
import { LeadRoutingFactsRegistry } from '../../../src/modules/business/organizations/routing/lead-routing-facts.registry.js';
import { leadOfEnvelope } from '../../../src/modules/business/organizations/routing/lead-routing.listener.js';
import { LeadRoutingService } from '../../../src/modules/business/organizations/routing/lead-routing.service.js';
import type {
  LeadRouteRow,
  LeadRoutingRow,
} from '../../../src/modules/business/organizations/routing/lead-routing.store.js';
import { RbacScopeParentRegistry } from '../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import {
  FakeKeyValue,
  fakeUserRoleRepository,
  grantRow,
  type FakeGrantRow,
} from '../config/rbac/support/fakes.js';
import { FakeOrganizationStore, organizationRow } from './support/organization-fakes.js';

const ORG = '0a0a0a0a-3333-4000-8000-000000000001';
const NORTH = '0d0d0d0d-3333-4000-8000-000000000001';
const SHOP_A = 'b0b0b0b0-3333-4000-8000-00000000000a';
const SHOP_B = 'b0b0b0b0-3333-4000-8000-00000000000b';
const SHOP_C = 'b0b0b0b0-3333-4000-8000-00000000000c';
const STRAY = 'b0b0b0b0-3333-4000-8000-00000000000d';
const PLUMBING = 'c0c0c0c0-3333-4000-8000-000000000001';
const ELECTRICAL = 'c0c0c0c0-3333-4000-8000-000000000002';

const FOUNDER = 'aaaaaaaa-3333-4000-8000-000000000001';
const NORTH_ANA = 'aaaaaaaa-3333-4000-8000-000000000002';
const NORTH_BEN = 'aaaaaaaa-3333-4000-8000-000000000003';
const HQ_DESK = 'aaaaaaaa-3333-4000-8000-000000000004';
const ANALYST = 'aaaaaaaa-3333-4000-8000-000000000005';

const LEAD_1 = 'eeeeeeee-3333-4000-8000-000000000001';
const LEAD_2 = 'eeeeeeee-3333-4000-8000-000000000002';
const LEAD_3 = 'eeeeeeee-3333-4000-8000-000000000003';
const CALL = 'eeeeeeee-3333-4000-8000-000000000004';
const THREAD = 'eeeeeeee-3333-4000-8000-000000000005';

/** Shop A sits at the origin; shop B ~11 km north; a customer point beside each. */
const PIN = {
  [SHOP_A]: { latitude: 51.5, longitude: -0.1 },
  [SHOP_B]: { latitude: 51.6, longitude: -0.1 },
  [SHOP_C]: { latitude: 52.5, longitude: -1.9 },
} as Record<string, { latitude: number; longitude: number }>;

class FakeRoutingStore {
  routing: LeadRoutingRow | null = null;
  readonly routes: LeadRouteRow[] = [];
  private next = 0;

  transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
  async routingOf(): Promise<LeadRoutingRow | null> {
    return this.routing === null ? null : { ...this.routing, cursors: { ...this.routing.cursors } };
  }
  async saveRouting(
    organizationId: string,
    rules: LeadRoutingRow['rules'],
    fallback: LeadRoutingRow['fallback'],
    actorId: string,
  ): Promise<LeadRoutingRow> {
    this.routing = {
      organizationId,
      rules: [...rules],
      fallback,
      cursors: {},
      updatedBy: actorId,
      updatedAt: new Date('2026-10-01T09:00:00.000Z'),
    };
    return this.routing;
  }
  async setCursors(_organizationId: string, cursors: Record<string, number>): Promise<void> {
    if (this.routing !== null) this.routing = { ...this.routing, cursors: { ...cursors } };
  }
  /** `UNIQUE (source, source_id)`. */
  async insertRoute(input: Omit<LeadRouteRow, 'id'>): Promise<LeadRouteRow | null> {
    if (this.routes.some((r) => r.source === input.source && r.sourceId === input.sourceId)) {
      return null;
    }
    this.next += 1;
    const row = { ...input, id: `ffffffff-3333-4000-8000-${String(this.next).padStart(12, '0')}` };
    this.routes.push(row);
    return row;
  }
  async routeOf(source: LeadRoutingSource, sourceId: string): Promise<LeadRouteRow | null> {
    return this.routes.find((r) => r.source === source && r.sourceId === sourceId) ?? null;
  }
  async routesOf(): Promise<LeadRouteRow[]> {
    return this.routes.toReversed();
  }
}

function build() {
  const grants: FakeGrantRow[] = [
    grantRow({
      id: 'g-1',
      user_id: FOUNDER,
      role: 'business.owner',
      scope: 'business',
      scope_id: ORG,
    }),
    grantRow({
      id: 'g-2',
      user_id: NORTH_ANA,
      role: 'business.manager',
      scope: 'business',
      scope_id: NORTH,
    }),
    grantRow({
      id: 'g-3',
      user_id: NORTH_BEN,
      role: 'business.customer_service',
      scope: 'business',
      scope_id: NORTH,
    }),
    grantRow({
      id: 'g-4',
      user_id: HQ_DESK,
      role: 'business.customer_service',
      scope: 'business',
      scope_id: ORG,
    }),
    grantRow({
      id: 'g-5',
      user_id: ANALYST,
      role: 'business.analyst',
      scope: 'business',
      scope_id: ORG,
    }),
  ];
  const { repository } = fakeUserRoleRepository(grants);
  const parents = new RbacScopeParentRegistry();
  const rbac = new RbacService(
    repository as never,
    {} as never,
    {} as never,
    new FakeKeyValue(),
    {} as never,
    parents,
  );

  const organizations = new FakeOrganizationStore();
  organizations.seedOrganization(
    organizationRow({ id: ORG, name: 'Pipes & Co', ownerUserId: FOUNDER }),
  );
  const locationA = organizations.seedLocation(ORG, SHOP_A, 'LDN-1');
  organizations.seedLocation(ORG, SHOP_B, 'LDN-2');
  organizations.seedLocation(ORG, SHOP_C, 'BHM-1');
  organizations.seedGroup(ORG, [SHOP_A, SHOP_B], NORTH);
  new OrganizationScopeParents(parents, organizations as never).onModuleInit();

  const store = new FakeRoutingStore();
  const facts = new LeadRoutingFactsRegistry();
  const leads = new Map<
    string,
    { businessId: string; categoryPath: string[]; point: { latitude: number; longitude: number } }
  >();
  facts.register({ source: 'service_lead', factsOf: async (leadId) => leads.get(leadId) ?? null });

  const plan = { allowed: true, asked: [] as { userId: string; key: string }[] };
  const entitlements = {
    can: async (context: { userId: string }, key: string) => {
      plan.asked.push({ userId: context.userId, key });
      return { allowed: plan.allowed };
    },
  };
  const told: {
    templateKey: string;
    recipients: unknown;
    variables: Record<string, unknown>;
    idempotencyKey: string;
  }[] = [];
  const notifications = { trigger: async (input: (typeof told)[number]) => told.push(input) };
  const audited: unknown[] = [];
  const audit = { record: async (entry: unknown) => audited.push(entry) };
  const config = { get: async () => 3 };
  const listings = {
    describe: async (ids: readonly string[]) =>
      new Map(
        ids.map((id) => [
          id,
          {
            businessId: id,
            name: `Shop ${id.slice(-1)}`,
            published: true,
            ownerUserId: FOUNDER,
            categoryIds: [PLUMBING],
            coordinates: PIN[id] ?? null,
            country: 'GB',
            timezone: 'Europe/London',
          },
        ]),
      ),
  };

  const service = new LeadRoutingService(
    store as never,
    organizations as never,
    facts,
    rbac,
    entitlements as never,
    notifications as never,
    config as never,
    audit as never,
    listings as never,
  );
  return { service, store, organizations, leads, plan, told, audited, locationA, facts };
}

const near = (businessId: string) => ({
  latitude: (PIN[businessId]?.latitude ?? 0) + 0.01,
  longitude: PIN[businessId]?.longitude ?? 0,
});

const RULES: LeadRoutingInput = {
  rules: [
    {
      name: 'North plumbing',
      when: [
        { kind: 'location_group', groupIds: [NORTH] },
        { kind: 'category', categoryIds: [PLUMBING] },
      ],
      action: { kind: 'round_robin', userIds: [NORTH_ANA, NORTH_BEN] },
    },
    {
      name: 'Walk-in distance',
      when: [{ kind: 'distance', maxKm: 5 }],
      action: { kind: 'member', userId: HQ_DESK },
    },
    {
      name: 'Birmingham',
      when: [{ kind: 'location', businessIds: [SHOP_C] }],
      action: { kind: 'location_team' },
    },
  ],
  fallback: { kind: 'member', userId: FOUNDER },
};

describe('lead routing — saving a rule set (TASK-101b)', () => {
  it('names every location, group and person that is not the organization’s', async () => {
    const h = build();
    await expect(
      h.service.save(
        ORG,
        {
          rules: [
            {
              name: 'x',
              when: [{ kind: 'location', businessIds: [STRAY] }],
              action: { kind: 'member', userId: ANALYST },
            },
          ],
          fallback: { kind: 'location_team' },
        },
        FOUNDER,
      ),
    ).rejects.toMatchObject({
      reason: 'invalid',
      details: {
        fieldErrors: [
          expect.objectContaining({ path: 'rules.0.when.0.businessIds.0', code: 'not_a_location' }),
          // An analyst holds no inbox permission: they do not handle leads.
          expect.objectContaining({ path: 'rules.0.action.userId', code: 'not_a_team_member' }),
        ],
      },
    });
    expect(h.store.routing).toBeNull();
  });

  it('saves a valid set whole, audited, and reads it back', async () => {
    const h = build();
    const saved = await h.service.save(ORG, RULES, FOUNDER);
    expect(saved).toMatchObject({
      organizationId: ORG,
      rules: RULES.rules,
      fallback: RULES.fallback,
    });
    expect(h.audited).toEqual([
      expect.objectContaining({ action: 'organization.lead_routing.save', entityId: ORG }),
    ]);
    expect(await h.service.read(ORG)).toEqual(saved);
  });

  it('refuses more rules than enterprise.routing_max_rules', async () => {
    const h = build();
    const many = { ...RULES, rules: [...RULES.rules, ...RULES.rules.slice(0, 1)] };
    await expect(h.service.save(ORG, many, FOUNDER)).rejects.toMatchObject({ reason: 'invalid' });
  });
});

describe('lead routing — each rule and the fallback (TASK-101b)', () => {
  let h: ReturnType<typeof build>;
  beforeEach(async () => {
    h = build();
    await h.service.save(ORG, RULES, FOUNDER);
  });

  it('rule 1: a north plumbing lead goes round the north team, one at a time', async () => {
    h.leads.set(LEAD_1, { businessId: SHOP_A, categoryPath: [PLUMBING], point: near(SHOP_A) });
    h.leads.set(LEAD_2, { businessId: SHOP_B, categoryPath: [PLUMBING], point: near(SHOP_B) });
    h.leads.set(LEAD_3, { businessId: SHOP_A, categoryPath: [PLUMBING], point: near(SHOP_A) });
    const picked = [];
    for (const lead of [LEAD_1, LEAD_2, LEAD_3]) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time: the turns are the point.
      const outcome = await h.service.route(
        'service_lead',
        lead,
        h.leads.get(lead)?.businessId ?? '',
      );
      picked.push(outcome.outcome === 'routed' ? outcome.route.assigneeUserId : outcome.outcome);
    }
    expect(picked).toEqual([NORTH_ANA, NORTH_BEN, NORTH_ANA]);
    expect(h.store.routes.map((r) => r.ruleName)).toEqual([
      'North plumbing',
      'North plumbing',
      'North plumbing',
    ]);
    // The plan is asked of the founder, not of anybody signed in.
    expect(h.plan.asked.at(-1)).toEqual({ userId: FOUNDER, key: 'enterprise.routing' });
  });

  it('rule 2: an electrical lead close to the shop goes to the desk', async () => {
    h.leads.set(LEAD_1, { businessId: SHOP_A, categoryPath: [ELECTRICAL], point: near(SHOP_A) });
    const outcome = await h.service.route('service_lead', LEAD_1, SHOP_A);
    expect(outcome).toMatchObject({
      outcome: 'routed',
      route: { ruleIndex: 1, assigneeUserId: HQ_DESK },
    });
  });

  it('rule 3: a Birmingham message stays with that listing’s team', async () => {
    const outcome = await h.service.route('receptionist_message', CALL, SHOP_C);
    expect(outcome).toMatchObject({
      outcome: 'routed',
      route: { ruleIndex: 2, assigneeUserId: null },
    });
    expect(h.told).toEqual([]);
  });

  it('the fallback: a north thread with no category and no point goes to the founder', async () => {
    // A customer's thread answers neither category nor distance: rules 1 and 2 pass it on.
    const outcome = await h.service.route('inbox_thread', THREAD, SHOP_B);
    expect(outcome).toMatchObject({
      outcome: 'routed',
      route: { ruleIndex: null, assigneeUserId: FOUNDER },
    });
    expect(h.told).toEqual([
      expect.objectContaining({
        templateKey: 'business.lead_routed',
        recipients: [{ userId: FOUNDER }],
        variables: expect.objectContaining({
          organizationName: 'Pipes & Co',
          source: 'conversation',
        }),
        idempotencyKey: `lead-route:${h.store.routes[0]?.id ?? ''}`,
      }),
    ]);
  });

  it('a rule that matches but names somebody who cannot work that listing passes it on', async () => {
    // Ana handles leads for the north group; Birmingham is not in it.
    await h.service.save(
      ORG,
      {
        rules: [
          {
            name: 'Ana takes Birmingham',
            when: [{ kind: 'location', businessIds: [SHOP_C] }],
            action: { kind: 'member', userId: NORTH_ANA },
          },
          {
            name: 'North pair',
            when: [{ kind: 'location', businessIds: [SHOP_C] }],
            action: { kind: 'round_robin', userIds: [NORTH_BEN, HQ_DESK] },
          },
        ],
        fallback: { kind: 'location_team' },
      },
      FOUNDER,
    );
    const outcome = await h.service.route('receptionist_message', CALL, SHOP_C);
    // Rule 1 matches, Ana is skipped; rule 2's round-robin skips Ben and lands on the desk.
    expect(outcome).toMatchObject({
      outcome: 'routed',
      route: { ruleIndex: 1, assigneeUserId: HQ_DESK },
    });
  });

  it('a person who no longer reaches the listing is skipped, round-robin included', async () => {
    // Shop A leaves the north group: Ana and Ben's grants no longer reach it.
    h.organizations.members.splice(0, h.organizations.members.length, {
      groupId: NORTH,
      businessId: SHOP_B,
    });
    h.leads.set(LEAD_1, { businessId: SHOP_A, categoryPath: [PLUMBING], point: near(SHOP_A) });
    const outcome = await h.service.route('service_lead', LEAD_1, SHOP_A);
    // Not in the group any more → rule 1 does not match; close by → the desk.
    expect(outcome).toMatchObject({
      outcome: 'routed',
      route: { ruleIndex: 1, assigneeUserId: HQ_DESK },
    });
  });
});

describe('lead routing — once, and never at a location that left (TASK-101b)', () => {
  let h: ReturnType<typeof build>;
  beforeEach(async () => {
    h = build();
    await h.service.save(ORG, RULES, FOUNDER);
    h.leads.set(LEAD_1, { businessId: SHOP_A, categoryPath: [PLUMBING], point: near(SHOP_A) });
  });

  it('a redelivered lead is routed once: one row, one notice, one turn of the round-robin', async () => {
    expect((await h.service.route('service_lead', LEAD_1, SHOP_A)).outcome).toBe('routed');
    expect(await h.service.route('service_lead', LEAD_1, SHOP_A)).toEqual({ outcome: 'duplicate' });
    expect(h.store.routes).toHaveLength(1);
    expect(h.told).toHaveLength(1);
    expect(h.store.routing?.cursors).toEqual({ '0': 1 });
  });

  it('the UNIQUE key decides when two deliveries pass the early check together', async () => {
    const [first, second] = await Promise.all([
      h.service.route('service_lead', LEAD_1, SHOP_A),
      h.service.route('service_lead', LEAD_1, SHOP_A),
    ]);
    expect([first.outcome, second.outcome].toSorted()).toEqual(['duplicate', 'routed']);
    expect(h.store.routes).toHaveLength(1);
    expect(h.store.routing?.cursors).toEqual({ '0': 1 });
  });

  it('a delivery that raced past the early check moves nothing: no row, no notice, no turn', async () => {
    expect((await h.service.route('service_lead', LEAD_1, SHOP_A)).outcome).toBe('routed');
    // The race window: the second delivery read "not routed" before the first committed.
    h.store.routeOf = async () => null;
    expect(await h.service.route('service_lead', LEAD_1, SHOP_A)).toEqual({ outcome: 'duplicate' });
    expect(h.store.routes).toHaveLength(1);
    expect(h.told).toHaveLength(1);
    expect(h.store.routing?.cursors).toEqual({ '0': 1 });
  });

  it('a location that left is never routed — nor a listing in no organization', async () => {
    h.locationA.status = 'left';
    expect(await h.service.route('service_lead', LEAD_1, SHOP_A)).toEqual({
      outcome: 'skipped',
      reason: 'not_a_location',
    });
    expect(await h.service.route('inbox_thread', THREAD, STRAY)).toEqual({
      outcome: 'skipped',
      reason: 'not_a_location',
    });
    expect(h.store.routes).toEqual([]);
    expect(h.told).toEqual([]);
  });

  it('a suspended organization routes nothing', async () => {
    const organization = h.organizations.organizations.get(ORG);
    if (organization !== undefined) organization.status = 'suspended';
    expect(await h.service.route('service_lead', LEAD_1, SHOP_A)).toEqual({
      outcome: 'skipped',
      reason: 'not_a_location',
    });
  });

  it('a lapsed plan or the flag off routes nothing, and the listing’s inbox is as before', async () => {
    h.plan.allowed = false;
    expect(await h.service.route('service_lead', LEAD_1, SHOP_A)).toEqual({
      outcome: 'skipped',
      reason: 'not_entitled',
    });
    expect(h.store.routes).toEqual([]);
  });

  it('a facts contributor that fails routes without its facts rather than losing the lead', async () => {
    h.facts.register({
      source: 'service_lead',
      factsOf: async () => {
        throw new Error('services is down');
      },
    });
    // No category, no point: rules 1 and 2 pass it on; shop A is not Birmingham → the fallback.
    expect(await h.service.route('service_lead', LEAD_1, SHOP_A)).toMatchObject({
      outcome: 'routed',
      route: { ruleIndex: null, assigneeUserId: FOUNDER },
    });
  });

  it('a lead whose facts name another listing is not trusted for them', async () => {
    h.leads.set(LEAD_2, { businessId: SHOP_C, categoryPath: [PLUMBING], point: near(SHOP_A) });
    expect(await h.service.route('service_lead', LEAD_2, SHOP_A)).toMatchObject({
      route: { ruleIndex: null },
    });
  });
});

const envelope = (name: string, payload: Record<string, unknown>) =>
  ({
    id: 'e',
    version: 1,
    occurredAt: '2026-10-01T09:00:00.000Z',
    actor: { type: 'system' },
    subject: { type: 'x', id: 'y' },
    name,
    payload,
  }) as never;

describe('leadOfEnvelope — which events are leads', () => {
  it('a delivered quote request, a taken message and a customer’s new thread', () => {
    expect(
      leadOfEnvelope(
        envelope('service_lead.updated', {
          leadId: LEAD_1,
          businessId: SHOP_A,
          change: 'delivered',
        }),
      ),
    ).toEqual({ source: 'service_lead', sourceId: LEAD_1, businessId: SHOP_A });
    expect(
      leadOfEnvelope(
        envelope('receptionist.message_taken', {
          callId: CALL,
          businessId: SHOP_A,
          outcome: 'message',
        }),
      ),
    ).toEqual({ source: 'receptionist_message', sourceId: CALL, businessId: SHOP_A });
    expect(
      leadOfEnvelope(
        envelope('conversation.updated', {
          conversationId: THREAD,
          businessId: SHOP_A,
          change: 'created',
          kind: 'user_business',
          subjectType: null,
        }),
      ),
    ).toEqual({ source: 'inbox_thread', sourceId: THREAD, businessId: SHOP_A });
  });

  it('nothing else: a viewed lead, a system thread, a pre-P101b envelope, a chat', () => {
    expect(
      leadOfEnvelope(
        envelope('service_lead.updated', { leadId: LEAD_1, businessId: SHOP_A, change: 'viewed' }),
      ),
    ).toBeNull();
    expect(
      leadOfEnvelope(
        envelope('conversation.updated', {
          conversationId: THREAD,
          businessId: SHOP_A,
          change: 'created',
          kind: 'user_business',
          subjectType: 'service_lead',
        }),
      ),
    ).toBeNull();
    expect(
      leadOfEnvelope(
        envelope('conversation.updated', {
          conversationId: THREAD,
          businessId: SHOP_A,
          change: 'created',
          kind: 'user_business',
        }),
      ),
    ).toBeNull();
    expect(
      leadOfEnvelope(
        envelope('conversation.updated', {
          conversationId: THREAD,
          businessId: null,
          change: 'created',
          kind: 'direct',
          subjectType: null,
        }),
      ),
    ).toBeNull();
  });
});
