/**
 * In-memory stand-ins for everything `modules/costshare` reaches for (P45).
 *
 * `FakeNegotiationPort` keeps the event, its participants and the lock count;
 * `FakeCostShareStore` keeps the three tables, including the transition log's
 * append-only rule. The real `NegotiationService`, `SchemeCatalogService` and
 * `EstimateService` run on top of them.
 */

import { vi } from 'vitest';
import {
  COST_SHARE_SCHEME_DEFAULTS,
  type CostShareEventType,
  type CostShareScheme,
  type Decision,
  type FeatureKey,
} from '@jeiger/contracts';

import type {
  CostShareSchemeRow,
  EventCostShareRow,
} from '../../../../src/modules/costshare/entities/cost-share.entity.js';
import type {
  NewTransition,
  SchemePatch,
} from '../../../../src/modules/costshare/cost-share.store.js';
import { CostShareEvents } from '../../../../src/modules/costshare/cost-share.events.js';
import { EstimateService } from '../../../../src/modules/costshare/estimate/estimate.service.js';
import { NegotiationService } from '../../../../src/modules/costshare/negotiation/negotiation.service.js';
import { SchemeCatalogService } from '../../../../src/modules/costshare/schemes/scheme-catalog.service.js';
import type {
  EventNegotiationPort,
  NegotiationParticipant,
  NegotiationPatch,
  NegotiationSnapshot,
} from '../../../../src/modules/event/negotiation/event-negotiation.port.js';

export const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
export const GUEST_USER = 'aaaaaaaa-0000-4000-8000-00000000a002';
export const OUTSIDER = 'aaaaaaaa-0000-4000-8000-00000000a003';
export const EVENT = 'eeeeeeee-0000-4000-8000-00000000e001';
export const PARTICIPANT_A = '99999999-0000-4000-8000-000000000a01';
export const PARTICIPANT_B = '99999999-0000-4000-8000-000000000b01';
export const PARTICIPANT_C = '99999999-0000-4000-8000-000000000c01';
export const VENUE = 'dddddddd-0000-4000-8000-00000000d001';
export const WINE = 'cccccccc-0000-4000-8000-00000000c001';
export const CAKE = 'cccccccc-0000-4000-8000-00000000c002';

export function participant(
  id: string,
  overrides: Partial<NegotiationParticipant> = {},
): NegotiationParticipant {
  return {
    id,
    userId: null,
    name: `Guest ${id.slice(-3)}`,
    status: 'Invited',
    sharePct: null,
    respondedAt: null,
    ...overrides,
  };
}

export function snapshot(overrides: Partial<NegotiationSnapshot> = {}): NegotiationSnapshot {
  return {
    eventId: EVENT,
    type: 'meetup',
    status: 'published',
    state: 'Draft',
    organizerUserId: ORGANIZER,
    groupId: null,
    currency: 'EUR',
    venueBusinessId: null,
    startsAt: new Date('2026-10-02T19:00:00.000Z'),
    costSchemeId: null,
    estimatedCostMinor: null,
    inviteExpiresAt: null,
    maxRounds: null,
    participants: [participant(PARTICIPANT_A)],
    themeProductIds: [WINE],
    ...overrides,
  };
}

export class FakeNegotiationPort implements EventNegotiationPort {
  readonly events = new Map<string, NegotiationSnapshot>();
  readonly editors = new Set<string>([ORGANIZER]);
  locks = 0;
  /** Runs inside `lockForNegotiation`, after the lock — to simulate a concurrent commit. */
  onLock: ((event: NegotiationSnapshot) => void) | undefined;

  seed(event: NegotiationSnapshot = snapshot()): NegotiationSnapshot {
    this.events.set(event.eventId, event);
    return event;
  }

  get(eventId = EVENT): NegotiationSnapshot {
    const event = this.events.get(eventId);
    if (event === undefined) throw new Error(`no event ${eventId}`);
    return event;
  }

  async snapshot(eventId: string): Promise<NegotiationSnapshot | undefined> {
    return this.events.get(eventId);
  }

  async lockForNegotiation(eventId: string): Promise<NegotiationSnapshot | undefined> {
    this.locks += 1;
    const event = this.events.get(eventId);
    if (event !== undefined) this.onLock?.(event);
    return this.events.get(eventId);
  }

  async applyNegotiation(eventId: string, patch: NegotiationPatch): Promise<void> {
    const event = this.get(eventId);
    const { participants: participantPatches, ...columns } = patch;
    const participants = event.participants.map((row) => {
      const change = participantPatches?.find((candidate) => candidate.id === row.id);
      if (change === undefined) return row;
      const { id: _id, ...fields } = change;
      return { ...row, ...fields };
    });
    this.events.set(eventId, { ...event, ...columns, participants });
  }

  async eventOfParticipant(participantId: string): Promise<string | undefined> {
    for (const event of this.events.values()) {
      if (event.participants.some((row) => row.id === participantId)) return event.eventId;
    }
    return undefined;
  }

  async editableBy(userId: string, eventId: string): Promise<boolean> {
    return this.events.has(eventId) && this.editors.has(userId);
  }
}

let schemeSequence = 0;
export function schemeRow(
  eventType: CostShareEventType,
  code: CostShareScheme,
  overrides: Partial<CostShareSchemeRow> = {},
): CostShareSchemeRow {
  schemeSequence += 1;
  const catalogued = COST_SHARE_SCHEME_DEFAULTS.find(
    (row) => row.eventType === eventType && row.code === code,
  );
  return {
    id: `5c5c5c5c-0000-4000-8000-${String(schemeSequence).padStart(12, '0')}`,
    eventType,
    code,
    label: catalogued?.label ?? code,
    position: catalogued?.position ?? 0,
    enabled: true,
    enabledRegions: [],
    featureKey: catalogued?.featureKey ?? null,
    configJson: {},
    updatedBy: null,
    updatedAt: new Date('2026-09-13T00:00:00.000Z'),
    ...overrides,
  };
}

export class FakeCostShareStore {
  readonly schemes: CostShareSchemeRow[] = COST_SHARE_SCHEME_DEFAULTS.map((row) =>
    schemeRow(row.eventType, row.code),
  );
  readonly terms = new Map<string, EventCostShareRow>();
  readonly transitions: NewTransition[] = [];

  async schemesFor(eventType: CostShareEventType): Promise<CostShareSchemeRow[]> {
    return this.schemes
      .filter((row) => row.eventType === eventType)
      .toSorted((a, b) => a.position - b.position);
  }

  async allSchemes(): Promise<CostShareSchemeRow[]> {
    return [...this.schemes];
  }

  async schemeById(id: string): Promise<CostShareSchemeRow | undefined> {
    return this.schemes.find((row) => row.id === id);
  }

  async schemeByCode(
    eventType: CostShareEventType,
    code: CostShareScheme,
  ): Promise<CostShareSchemeRow | undefined> {
    return this.schemes.find((row) => row.eventType === eventType && row.code === code);
  }

  scheme(eventType: CostShareEventType, code: CostShareScheme): CostShareSchemeRow {
    const row = this.schemes.find(
      (candidate) => candidate.eventType === eventType && candidate.code === code,
    );
    if (row === undefined) throw new Error(`no scheme ${eventType}/${code}`);
    return row;
  }

  async updateScheme(id: string, patch: SchemePatch): Promise<CostShareSchemeRow | undefined> {
    const index = this.schemes.findIndex((row) => row.id === id);
    if (index === -1) return undefined;
    this.schemes[index] = { ...this.schemes[index]!, ...patch, updatedAt: new Date() };
    return this.schemes[index];
  }

  async termsFor(eventId: string): Promise<EventCostShareRow | undefined> {
    return this.terms.get(eventId);
  }

  async saveTerms(terms: Omit<EventCostShareRow, 'createdAt' | 'updatedAt'>): Promise<void> {
    // `event_cost_shares_deferred_check` and `_rps_no_override_check`, as the table holds them.
    if ((terms.schemeCode === 'RPS_CHALLENGE') !== (terms.organizerSharePct === null)) {
      throw new Error('violates check constraint "event_cost_shares_deferred_check"');
    }
    if (terms.schemeCode === 'RPS_CHALLENGE' && terms.overrideCostMinor !== null) {
      throw new Error('violates check constraint "event_cost_shares_rps_no_override_check"');
    }
    this.terms.set(terms.eventId, { ...terms, createdAt: new Date(), updatedAt: new Date() });
  }

  async appendTransitions(rows: readonly NewTransition[]): Promise<void> {
    for (const row of rows) {
      if (row.fromState === row.toState) {
        throw new Error('violates check constraint "event_state_transitions_moved_check"');
      }
    }
    this.transitions.push(...rows);
  }

  async transitionsFor(eventId: string): Promise<NewTransition[]> {
    return this.transitions.filter((row) => row.eventId === eventId);
  }
}

export interface Harness {
  readonly service: NegotiationService;
  readonly schemes: SchemeCatalogService;
  readonly port: FakeNegotiationPort;
  readonly store: FakeCostShareStore;
  readonly config: Record<string, unknown>;
  readonly queues: { add: ReturnType<typeof vi.fn> };
  readonly bus: { publish: ReturnType<typeof vi.fn> };
  readonly audit: { record: ReturnType<typeof vi.fn> };
  /** Feature keys the resolver refuses, with the reason. */
  readonly denied: Map<FeatureKey, Decision>;
  readonly prices: Map<string, { priceMinor: string | null; currency: string }>;
}

export function harness(): Harness {
  const port = new FakeNegotiationPort();
  const store = new FakeCostShareStore();
  const config: Record<string, unknown> = {
    'costshare.pct_steps': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    'event.invite_expiry_hours': 72,
    'event.counter_proposal_max_rounds': 3,
  };
  const denied = new Map<FeatureKey, Decision>();
  const prices = new Map<string, { priceMinor: string | null; currency: string }>([
    [WINE, { priceMinor: '4000', currency: 'EUR' }],
    [CAKE, { priceMinor: '1000', currency: 'EUR' }],
  ]);

  const resolver = {
    can: vi.fn(async (_context: unknown, key: FeatureKey) => denied.get(key) ?? { allowed: true }),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const queues = { add: vi.fn(async () => ({ id: 'job' })) };
  const bus = { publish: vi.fn(async () => ({ id: 'e', streamId: '1-0' })) };
  const configStore = { get: vi.fn(async (key: string) => config[key]) };
  const dataSource = {
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run({}),
  };
  const products = {
    getPublic: async (id: string) => {
      const price = prices.get(id);
      if (price === undefined) throw new Error(`no product ${id}`);
      return { id, ...price };
    },
  };
  const venues = { pricingOf: async () => null };

  const schemes = new SchemeCatalogService(
    dataSource as never,
    store as never,
    resolver as never,
    audit as never,
  );
  const service = new NegotiationService(
    dataSource as never,
    port,
    store as never,
    schemes,
    new EstimateService(products as never, venues as never),
    configStore as never,
    queues as never,
    new CostShareEvents(bus as never),
  );

  return { service, schemes, port, store, config, queues, bus, audit, denied, prices };
}

export const ACTOR = { userId: ORGANIZER, entitlement: { userId: ORGANIZER, country: 'DE' } };

/** The domain event names published, in order. */
export function published(bus: { publish: ReturnType<typeof vi.fn> }): string[] {
  return bus.publish.mock.calls.map((call) => (call[0] as { name: string }).name);
}
