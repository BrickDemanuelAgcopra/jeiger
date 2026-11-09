/**
 * In-memory stand-ins for everything `modules/costshare` reaches for (P45).
 *
 * `FakeNegotiationPort` keeps the event, its participants and the lock count;
 * `FakeCostShareStore` keeps the three tables, including the transition log's
 * append-only rule, and P46's `proposal_rounds`. The real `NegotiationService`,
 * `SchemeCatalogService` and `EstimateService` run on top of them; the invitation
 * dispatcher is a spy here and runs for real in `invitation.service.test.ts`.
 *
 * P47 adds the round decisions (`decideRound`, `roundForUpdate`, …), the port's
 * `announceScheduleChange`, and `ProposalDecisionService` on the same fakes, with
 * the funnel recorder and the notifier as spies.
 */

import { vi } from 'vitest';
import {
  COST_SHARE_SCHEME_DEFAULTS,
  type CostShareEventType,
  type CostShareScheme,
  type Decision,
  type FeatureKey,
} from '@jeiger/contracts';

import { DateEventMatchRegistry } from '../../../../src/modules/event/participants/date-event-match.registry.js';
import type {
  CostShareSchemeRow,
  EventCostShareRow,
  ProposalRoundRow,
} from '../../../../src/modules/costshare/entities/cost-share.entity.js';
import type {
  NewProposalRound,
  NewTransition,
  RoundDecision,
  SchemePatch,
} from '../../../../src/modules/costshare/cost-share.store.js';
import { CostShareEvents } from '../../../../src/modules/costshare/cost-share.events.js';
import { EstimateService } from '../../../../src/modules/costshare/estimate/estimate.service.js';
import { NegotiationService } from '../../../../src/modules/costshare/negotiation/negotiation.service.js';
import { ProposalDecisionService } from '../../../../src/modules/costshare/negotiation/proposal-decision.service.js';
import { SchemeCatalogService } from '../../../../src/modules/costshare/schemes/scheme-catalog.service.js';
import type {
  EventNegotiationPort,
  InvitationContact,
  InvitationFacts,
  NegotiationParticipant,
  NegotiationPatch,
  NegotiationListRow,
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
    hasInviteToken: false,
    inviteTokenUsedAt: null,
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
    // A Date Event's invitee is an account: an RPS Challenge cannot be sent to
    // anybody else (P61, `invitee_needs_account`).
    participants: [
      participant(PARTICIPANT_A, overrides.type === 'date' ? { userId: GUEST_USER } : {}),
    ],
    themeProductIds: [WINE],
    themeQuantities: new Map(),
    ...overrides,
  };
}

export class FakeNegotiationPort implements EventNegotiationPort {
  readonly events = new Map<string, NegotiationSnapshot>();
  readonly editors = new Set<string>([ORGANIZER]);
  locks = 0;
  /** participant id → token hash, as `event_participants.invite_token_hash` holds it. */
  readonly tokenHashes = new Map<string, string>();
  /** participant id → opened contact. */
  readonly contacts = new Map<string, InvitationContact>();
  facts: InvitationFacts = {
    title: 'Wine night',
    description: 'Bring a friend.',
    startsAt: new Date('2026-10-02T19:00:00.000Z'),
    durationMin: 120,
    timezone: 'Europe/Berlin',
  };
  /** Runs inside `lockForNegotiation`, after the lock — to simulate a concurrent commit. */
  onLock: ((event: NegotiationSnapshot) => void) | undefined;
  /** P47: `event.updated` announcements, in order. */
  readonly announcements: { eventId: string; actorId: string | null; reverifyVenue: boolean }[] =
    [];

  async announceScheduleChange(
    eventId: string,
    actorId: string | null,
    options: { readonly reverifyVenue: boolean },
  ): Promise<void> {
    this.announcements.push({ eventId, actorId, reverifyVenue: options.reverifyVenue });
  }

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

  /**
   * P55's admin list. Filters in memory over whatever the test seeded, so a
   * spec that never calls it needs to know nothing about it — which is the
   * point of the fake implementing the whole port rather than a cast.
   */
  async listNegotiations(filter: {
    readonly states?: readonly string[];
    readonly types?: readonly string[];
    readonly organizerUserId?: string;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: NegotiationListRow[]; total: number }> {
    const matching = [...this.events.values()].filter(
      (event) =>
        (filter.states === undefined || filter.states.includes(event.state)) &&
        (filter.types === undefined || filter.types.includes(event.type)) &&
        (filter.organizerUserId === undefined || event.organizerUserId === filter.organizerUserId),
    );

    const items = matching
      .slice(filter.offset, filter.offset + filter.limit)
      .map((event): NegotiationListRow => {
        const counts = { Invited: 0, Accepted: 0, Rejected: 0, CounterProposed: 0 };
        for (const entry of event.participants) counts[entry.status] += 1;
        return {
          eventId: event.eventId,
          title: null,
          type: event.type,
          state: event.state,
          organizerUserId: event.organizerUserId,
          startsAt: event.startsAt,
          inviteExpiresAt: event.inviteExpiresAt,
          maxRounds: event.maxRounds,
          counts,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        };
      });
    return { items, total: matching.length };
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
      const { id: _id, inviteTokenHash, ...fields } = change;
      if (inviteTokenHash !== undefined) {
        if (inviteTokenHash === null) this.tokenHashes.delete(row.id);
        else this.tokenHashes.set(row.id, inviteTokenHash);
      }
      return {
        ...row,
        ...fields,
        hasInviteToken: this.tokenHashes.has(row.id),
      };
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

  async participantByInviteToken(eventId: string, tokenHash: string): Promise<string | undefined> {
    const event = this.events.get(eventId);
    return event?.participants.find((row) => this.tokenHashes.get(row.id) === tokenHash)?.id;
  }

  async participantOfUser(eventId: string, userId: string): Promise<string | undefined> {
    return this.events.get(eventId)?.participants.find((row) => row.userId === userId)?.id;
  }

  async invitationFacts(eventId: string): Promise<InvitationFacts | undefined> {
    return this.events.has(eventId) ? this.facts : undefined;
  }

  async invitationContacts(
    eventId: string,
    participantIds: readonly string[],
  ): Promise<InvitationContact[]> {
    const event = this.events.get(eventId);
    return (event?.participants ?? [])
      .filter((row) => participantIds.includes(row.id))
      .map(
        (row) =>
          this.contacts.get(row.id) ?? {
            participantId: row.id,
            userId: row.userId,
            name: row.name,
            email: `${row.id.slice(-3)}@example.org`,
            phone: null,
          },
      );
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
  readonly rounds: ProposalRoundRow[] = [];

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

  async roundCount(participantId: string): Promise<number> {
    return this.rounds.filter((row) => row.participantId === participantId).length;
  }

  async openRound(round: NewProposalRound): Promise<string> {
    // `proposal_rounds_proposes_check` and `_unique`, as the table holds them.
    if (
      round.proposedPct === null &&
      round.proposedStartsAt === null &&
      round.proposedVenueId === null
    ) {
      throw new Error('violates check constraint "proposal_rounds_proposes_check"');
    }
    if (
      this.rounds.some(
        (row) => row.participantId === round.participantId && row.roundNo === round.roundNo,
      )
    ) {
      throw new Error('duplicate key value violates unique constraint "proposal_rounds_unique"');
    }
    const id = `7a7a7a7a-0000-4000-8000-${String(this.rounds.length + 1).padStart(12, '0')}`;
    this.rounds.push({
      ...round,
      id,
      kind: 'counter',
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      createdAt: new Date(),
    });
    return id;
  }

  async roundForUpdate(eventId: string, roundId: string): Promise<ProposalRoundRow | undefined> {
    return this.rounds.find((row) => row.id === roundId && row.eventId === eventId);
  }

  async roundById(roundId: string): Promise<ProposalRoundRow | undefined> {
    return this.rounds.find((row) => row.id === roundId);
  }

  async decideRound(roundId: string, decision: RoundDecision): Promise<boolean> {
    // `proposal_rounds_decided_by_check`, as the table holds it.
    if (decision.decidedBy !== null && decision.status === 'expired') {
      throw new Error('violates check constraint "proposal_rounds_decided_by_check"');
    }
    const index = this.rounds.findIndex((row) => row.id === roundId && row.status === 'pending');
    if (index === -1) return false;
    this.rounds[index] = { ...this.rounds[index]!, ...decision };
    return true;
  }

  async roundsForEvent(eventId: string): Promise<ProposalRoundRow[]> {
    return this.rounds.filter((row) => row.eventId === eventId);
  }

  async pendingRoundsFor(eventId: string): Promise<ProposalRoundRow[]> {
    return this.rounds.filter((row) => row.eventId === eventId && row.status === 'pending');
  }

  async forgetDecider(userId: string): Promise<number> {
    let count = 0;
    for (const [index, row] of this.rounds.entries()) {
      if (row.decidedBy === userId) {
        this.rounds[index] = { ...row, decidedBy: null };
        count += 1;
      }
    }
    return count;
  }

  async roundsDecidedBy(userId: string): Promise<ProposalRoundRow[]> {
    return this.rounds.filter((row) => row.decidedBy === userId);
  }

  /** TASK-211: no RPS payment questions are kept by this fake; erasure removes none. */
  async forgetPaymentQuestions(_userId: string): Promise<number> {
    return 0;
  }

  async paymentQuestionsOf(_userId: string): Promise<never[]> {
    return [];
  }

  async latestRound(participantId: string): Promise<ProposalRoundRow | undefined> {
    return this.rounds
      .filter((row) => row.participantId === participantId)
      .toSorted((a, b) => b.roundNo - a.roundNo)[0];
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
  readonly dispatcher: { dispatch: ReturnType<typeof vi.fn> };
  /** P47. */
  readonly decisions: ProposalDecisionService;
  readonly funnel: { record: ReturnType<typeof vi.fn> };
  readonly notifier: {
    decided: ReturnType<typeof vi.fn>;
    roundExpired: ReturnType<typeof vi.fn>;
    eventExpired: ReturnType<typeof vi.fn>;
  };
  /** Venues the decision service may bind: id → bookable, categories. */
  readonly venues: Map<string, { bookable: boolean; categoryIds: string[] }>;
  /** P61: `date_event.require_match`, off in `config` unless a test turns it on. */
  readonly matches: DateEventMatchRegistry;
}

export function harness(): Harness {
  const port = new FakeNegotiationPort();
  const store = new FakeCostShareStore();
  const config: Record<string, unknown> = {
    'costshare.pct_steps': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    'event.invite_expiry_hours': 72,
    'event.counter_proposal_max_rounds': 3,
    'event.counter.auto_reverify_venue': false,
    // TASK-143: the ceiling of a planned headcount.
    'event.max_participants': 50,
    // P61: the rule has its own tests; these ones are about the negotiation.
    'date_event.require_match': false,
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
  const venueRows = new Map<string, { bookable: boolean; categoryIds: string[] }>([
    [VENUE, { bookable: true, categoryIds: ['c-venue'] }],
  ]);
  const venues = {
    pricingOf: async () => null,
    bookingProfile: async (id: string) => {
      const row = venueRows.get(id);
      return row === undefined
        ? undefined
        : { id, name: `Venue ${id.slice(-3)}`, bookable: row.bookable };
    },
    categoryIdsOf: async (id: string) => venueRows.get(id)?.categoryIds ?? [],
  };
  const dispatcher = { dispatch: vi.fn(async () => 0) };
  const funnel = { record: vi.fn(async () => undefined) };
  const notifier = {
    decided: vi.fn(async () => undefined),
    roundExpired: vi.fn(async () => undefined),
    eventExpired: vi.fn(async () => undefined),
  };
  const estimates = new EstimateService(products as never, venues as never);

  const schemes = new SchemeCatalogService(
    dataSource as never,
    store as never,
    resolver as never,
    audit as never,
  );
  const matches = new DateEventMatchRegistry(configStore as never);
  const service = new NegotiationService(
    dataSource as never,
    port,
    store as never,
    schemes,
    estimates,
    configStore as never,
    queues as never,
    new CostShareEvents(bus as never),
    dispatcher as never,
    funnel as never,
    notifier as never,
    matches,
  );
  const decisions = new ProposalDecisionService(
    dataSource as never,
    port,
    store as never,
    service,
    estimates,
    configStore as never,
    venues as never,
    resolver as never,
    new CostShareEvents(bus as never),
    dispatcher as never,
    notifier as never,
    funnel as never,
  );

  return {
    service,
    schemes,
    port,
    store,
    config,
    queues,
    bus,
    audit,
    denied,
    prices,
    dispatcher,
    decisions,
    funnel,
    notifier,
    venues: venueRows,
    matches,
  };
}

export const ACTOR = { userId: ORGANIZER, entitlement: { userId: ORGANIZER, country: 'DE' } };

/** The domain event names published, in order. */
export function published(bus: { publish: ReturnType<typeof vi.fn> }): string[] {
  return bus.publish.mock.calls.map((call) => (call[0] as { name: string }).name);
}
