/* oxlint-disable no-await-in-loop -- in-memory fakes whose methods are `async`
   only because the real ones are. */
/**
 * In-memory stand-ins for what the settlement services reach: the store, the
 * ledger, and the ports of the modules around them.
 *
 * `FakeSettlementStore` models what the service depends on — a row locked is
 * the row as it is now, a move writes the status and a transition entry, a
 * patch skips `undefined` like `toSet`, and money is kept as the bigint strings
 * the entity carries. The SQL itself (the sweeps' predicates, the insert's
 * `ON CONFLICT`) is the integration suite's; these tests drive the rules.
 */

import type {
  SettlementChargeStatus,
  SettlementStatus,
  Transaction,
  TransactionStatus,
} from '@jeiger/contracts';

import type {
  SettlementChargeRow,
  SettlementRow,
  SettlementTransitionRow,
} from '../../../../src/modules/commerce/settlements/settlement.entity.js';
import type {
  ChargePatch,
  NewSettlement,
  NewSettlementCharge,
  SettlementActor,
  SettlementPatch,
} from '../../../../src/modules/commerce/settlements/settlement.store.js';
import type { SettlementTerms } from '../../../../src/modules/costshare/settlement/cost-share-settlement.port.js';

export const EVENT = '0c0c0c0c-7777-4777-8777-777777777701';
export const SETTLEMENT = '0c0c0c0c-7777-4777-8777-777777777702';
export const VENUE = '0c0c0c0c-7777-4777-8777-777777777703';
export const ORGANIZER = '0c0c0c0c-7777-4777-8777-777777777704';
export const PAYER = '0c0c0c0c-7777-4777-8777-777777777705';
export const PARTICIPANT = '0c0c0c0c-7777-4777-8777-777777777706';
export const CHARGE_A = '0c0c0c0c-7777-4777-8777-7777777777a1';
export const CHARGE_B = '0c0c0c0c-7777-4777-8777-7777777777b1';

export const HOUR = 3_600_000;
export const T0 = new Date('2026-10-01T12:00:00.000Z');
export const at = (hours: number): Date => new Date(T0.getTime() + hours * HOUR);

let rowSequence = 0;
const nextId = (prefix: string): string => {
  rowSequence += 1;
  return `${prefix}-${String(rowSequence).padStart(4, '0')}`;
};

export function settlementRow(overrides: Partial<SettlementRow> = {}): SettlementRow {
  return {
    id: SETTLEMENT,
    eventId: EVENT,
    eventType: 'meetup',
    organizerUserId: ORGANIZER,
    venueBusinessId: VENUE,
    payeeUserId: null,
    region: 'GB',
    currency: 'GBP',
    totalAmount: '10000',
    depositAmount: '2000',
    retainedAmount: '0',
    stream: 'commission_costshare',
    decidedByRps: false,
    chargePolicy: 'on_confirm',
    confirmedAt: at(-48),
    eventStartsAt: at(24),
    eventEndsAt: at(26),
    chargeDueAt: at(-1),
    payoutDueAt: at(26),
    status: 'scheduled',
    holdReason: null,
    heldFrom: null,
    closeReason: null,
    payoutStatus: 'none',
    payoutTransactionId: null,
    paidOutAt: null,
    closedAt: null,
    createdAt: at(-48),
    updatedAt: at(-48),
    ...overrides,
  } as SettlementRow;
}

export function chargeRow(overrides: Partial<SettlementChargeRow> = {}): SettlementChargeRow {
  return {
    id: CHARGE_A,
    settlementId: SETTLEMENT,
    party: 'participant',
    participantId: PARTICIPANT,
    payerUserId: PAYER,
    sharePct: 50,
    amount: '5000',
    feeAmount: '250',
    feeScheduleId: null,
    refundedAmount: '0',
    status: 'scheduled',
    transactionId: null,
    attempts: 0,
    lastFailureCode: null,
    nextRetryAt: null,
    askedAt: null,
    payBy: null,
    remindersSent: 0,
    nextReminderAt: null,
    payTokenHash: null,
    paidAt: null,
    createdAt: at(-48),
    updatedAt: at(-48),
    ...overrides,
  } as SettlementChargeRow;
}

const MONEY_KEYS = new Set(['retainedAmount', 'refundedAmount', 'totalAmount', 'depositAmount']);

function applyPatch<T extends object>(row: T, patch: object): T {
  const next: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    next[key] = MONEY_KEYS.has(key) && typeof value === 'number' ? String(value) : value;
  }
  return next as T;
}

export interface FakeTransition {
  readonly settlementId: string;
  readonly chargeId: string | null;
  readonly from: string | null;
  readonly to: string;
  readonly actor: SettlementActor;
  readonly reason: string;
}

/** `SettlementStore`, in memory. */
export class FakeSettlementStore {
  readonly settlements = new Map<string, SettlementRow>();
  readonly charges = new Map<string, SettlementChargeRow>();
  readonly transitions: FakeTransition[] = [];
  /** Lists the sweep reads, set per test. */
  dueCharge: SettlementRow[] = [];
  duePayout: SettlementRow[] = [];
  held: SettlementRow[] = [];
  workDue: SettlementChargeRow[] = [];
  collectingIds: string[] = [];
  transitionRows: SettlementTransitionRow[] = [];
  listed: { items: SettlementRow[]; total: number } | null = null;
  totalsRows: unknown[] = [];
  readonly listFilters: unknown[] = [];
  detached = { charges: 0, organized: 0 };
  /** When set, `insert` answers the existing row as `inserted: false`. */
  insertIgnored = false;

  put(...rows: SettlementRow[]): this {
    for (const row of rows) this.settlements.set(row.id, row);
    return this;
  }

  putCharge(...rows: SettlementChargeRow[]): this {
    for (const row of rows) this.charges.set(row.id, row);
    return this;
  }

  settlement(id = SETTLEMENT): SettlementRow {
    const row = this.settlements.get(id);
    if (row === undefined) throw new Error(`no settlement ${id}`);
    return row;
  }

  charge(id = CHARGE_A): SettlementChargeRow {
    const row = this.charges.get(id);
    if (row === undefined) throw new Error(`no charge ${id}`);
    return row;
  }

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work({} as never);
  }

  async insert(
    _manager: unknown,
    settlement: NewSettlement,
    charges: readonly NewSettlementCharge[],
    actor: SettlementActor,
  ): Promise<{ row: SettlementRow; inserted: boolean }> {
    const existing = await this.findByEvent(settlement.eventId);
    if (this.insertIgnored && existing !== null) return { row: existing, inserted: false };
    const row = settlementRow({
      ...settlement,
      id: nextId('settlement'),
      totalAmount: String(settlement.totalAmount),
      depositAmount: String(settlement.depositAmount),
      retainedAmount: '0',
      payoutStatus: 'none',
    } as Partial<SettlementRow>);
    this.put(row);
    this.transitions.push({
      settlementId: row.id,
      chargeId: null,
      from: null,
      to: settlement.status,
      actor,
      reason: settlement.closeReason ?? 'event_confirmed',
    });
    for (const charge of charges) {
      this.putCharge(
        chargeRow({
          id: nextId('charge'),
          settlementId: row.id,
          party: charge.party,
          participantId: charge.participantId,
          payerUserId: charge.payerUserId,
          sharePct: charge.sharePct,
          amount: String(charge.amount),
          feeAmount: String(charge.feeAmount),
          feeScheduleId: charge.feeScheduleId,
        }),
      );
    }
    return { row, inserted: true };
  }

  async moveSettlement(
    _manager: unknown,
    settlement: SettlementRow,
    to: SettlementStatus,
    actor: SettlementActor,
    reason: string,
    patch: SettlementPatch = {},
  ): Promise<void> {
    await this.patchSettlement(_manager, settlement.id, { ...patch, status: to });
    this.transitions.push({
      settlementId: settlement.id,
      chargeId: null,
      from: settlement.status,
      to,
      actor,
      reason,
    });
  }

  async patchSettlement(
    _manager: unknown,
    id: string,
    patch: SettlementPatch & { readonly status?: SettlementStatus },
  ): Promise<void> {
    const row = this.settlements.get(id);
    if (row !== undefined) this.settlements.set(id, applyPatch(row, patch));
  }

  async moveCharge(
    _manager: unknown,
    charge: SettlementChargeRow,
    to: SettlementChargeStatus,
    actor: SettlementActor,
    reason: string,
    patch: ChargePatch = {},
  ): Promise<void> {
    await this.patchCharge(_manager, charge.id, { ...patch, status: to });
    this.transitions.push({
      settlementId: charge.settlementId,
      chargeId: charge.id,
      from: charge.status,
      to,
      actor,
      reason,
    });
  }

  async patchCharge(
    _manager: unknown,
    id: string,
    patch: ChargePatch & { readonly status?: SettlementChargeStatus },
  ): Promise<void> {
    const row = this.charges.get(id);
    if (row !== undefined) this.charges.set(id, applyPatch(row, patch));
  }

  async findById(id: string): Promise<SettlementRow | null> {
    return this.settlements.get(id) ?? null;
  }

  async findByEvent(eventId: string): Promise<SettlementRow | null> {
    return [...this.settlements.values()].find((row) => row.eventId === eventId) ?? null;
  }

  async lockSettlement(_manager: unknown, id: string): Promise<SettlementRow | null> {
    return this.findById(id);
  }

  async lockCharges(_manager: unknown, settlementId: string): Promise<SettlementChargeRow[]> {
    return this.chargesOf(settlementId);
  }

  async chargesOf(settlementId: string): Promise<SettlementChargeRow[]> {
    return [...this.charges.values()].filter((row) => row.settlementId === settlementId);
  }

  async chargesOfMany(ids: readonly string[]): Promise<SettlementChargeRow[]> {
    return [...this.charges.values()].filter((row) => ids.includes(row.settlementId));
  }

  async findCharge(id: string): Promise<SettlementChargeRow | null> {
    return this.charges.get(id) ?? null;
  }

  async findChargeByTokenHash(hash: string): Promise<SettlementChargeRow | null> {
    return [...this.charges.values()].find((row) => row.payTokenHash === hash) ?? null;
  }

  async transitionsOf(): Promise<SettlementTransitionRow[]> {
    return this.transitionRows;
  }

  async chargesForPayer(userId: string): Promise<SettlementChargeRow[]> {
    return [...this.charges.values()].filter((row) => row.payerUserId === userId);
  }

  async findMany(ids: readonly string[]): Promise<SettlementRow[]> {
    return [...this.settlements.values()].filter((row) => ids.includes(row.id));
  }

  async forOrganizer(userId: string): Promise<SettlementRow[]> {
    return [...this.settlements.values()].filter((row) => row.organizerUserId === userId);
  }

  async list(filter: unknown): Promise<{ items: SettlementRow[]; total: number }> {
    this.listFilters.push(filter);
    if (this.listed !== null) return this.listed;
    const items = [...this.settlements.values()];
    return { items, total: items.length };
  }

  async totals(): Promise<unknown[]> {
    return this.totalsRows;
  }

  async dueForCharge(): Promise<SettlementRow[]> {
    return this.dueCharge;
  }

  async dueForPayout(): Promise<SettlementRow[]> {
    return this.duePayout;
  }

  async heldForPayee(): Promise<SettlementRow[]> {
    return this.held;
  }

  async chargesWithWorkDue(): Promise<SettlementChargeRow[]> {
    return this.workDue;
  }

  async collectingWithoutOpenCharges(): Promise<string[]> {
    return this.collectingIds;
  }

  async detach(): Promise<{ charges: number; organized: number }> {
    return this.detached;
  }
}

/** `LedgerService` plus `LedgerStore.metadataOf`, over one map of rows. */
export class FakeLedger {
  readonly rows = new Map<string, Transaction>();
  readonly metadata = new Map<string, Record<string, string>>();
  readonly recorded: Record<string, unknown>[] = [];
  readonly advanced: { id: string; to: TransactionStatus; ref?: string | undefined }[] = [];
  failRecord = false;
  failAttach = false;

  row(overrides: Partial<Transaction> & { id: string }): Transaction {
    const row = {
      type: 'settlement',
      payerId: PAYER,
      payeeId: VENUE,
      eventId: EVENT,
      giftId: null,
      amount: 5_000,
      feeAmount: 250,
      taxAmount: 0,
      refundedAmount: 0,
      currency: 'GBP',
      stream: 'commission_costshare',
      surface: 'system',
      region: 'GB',
      planId: null,
      provider: 'stripe',
      providerRef: null,
      status: 'pending',
      parentTransactionId: null,
      feeScheduleId: null,
      partnerId: null,
      createdAt: T0.toISOString(),
      updatedAt: T0.toISOString(),
      ...overrides,
    } as Transaction;
    this.rows.set(row.id, row);
    return row;
  }

  async record(entry: Record<string, unknown>): Promise<Transaction> {
    if (this.failRecord) throw new Error('ledger down');
    this.recorded.push(entry);
    const id = nextId('txn');
    const row = this.row({
      id,
      status: entry['status'] as TransactionStatus,
      amount: entry['amount'] as number,
      type: entry['type'] as Transaction['type'],
    });
    const metadata = entry['metadata'] as Record<string, string> | undefined;
    if (metadata !== undefined) this.metadata.set(id, metadata);
    return row;
  }

  async advance(id: string, to: TransactionStatus, ref?: string): Promise<Transaction | null> {
    this.advanced.push({ id, to, ref });
    const row = this.rows.get(id);
    if (row === undefined) return null;
    const next = { ...row, status: to, ...(ref === undefined ? {} : { providerRef: ref }) };
    this.rows.set(id, next);
    return next;
  }

  async attachProviderRef(id: string, ref: string): Promise<Transaction | null> {
    if (this.failAttach) throw new Error('already cites another');
    const row = this.rows.get(id);
    if (row === undefined) return null;
    const next = { ...row, providerRef: ref };
    this.rows.set(id, next);
    return next;
  }

  async findById(id: string): Promise<Transaction | null> {
    return this.rows.get(id) ?? null;
  }

  async metadataOf(id: string): Promise<Readonly<Record<string, string>> | null> {
    return this.metadata.get(id) ?? null;
  }
}

/** `SettlementAnnouncer`, recording what it was asked to say. */
export class FakeAnnouncer {
  readonly changes: { id: string; change: string; chargeId?: string | undefined }[] = [];
  readonly due: { chargeId: string; token: string | null; declined: boolean }[] = [];
  readonly receipts: string[] = [];
  readonly refundNotices: { chargeId: string; amount: number; retained: boolean }[] = [];

  async changed(settlement: SettlementRow, change: string, chargeId?: string): Promise<void> {
    this.changes.push({ id: settlement.id, change, chargeId });
  }

  async paymentDue(input: {
    charge: SettlementChargeRow;
    token: string | null;
    declined: boolean;
  }): Promise<void> {
    this.due.push({ chargeId: input.charge.id, token: input.token, declined: input.declined });
  }

  async charged(input: { charge: SettlementChargeRow }): Promise<void> {
    this.receipts.push(input.charge.id);
  }

  async refunded(input: {
    charge: SettlementChargeRow;
    amount: number;
    retained: boolean;
  }): Promise<void> {
    this.refundNotices.push({
      chargeId: input.charge.id,
      amount: input.amount,
      retained: input.retained,
    });
  }

  kinds(): string[] {
    return this.changes.map((entry) => entry.change);
  }
}

/** `SettlementScheduler`. */
export class FakeScheduler {
  readonly charges: { id: string; at: Date }[] = [];
  readonly payouts: { id: string; at: Date }[] = [];

  async charge(id: string, dueAt: Date): Promise<void> {
    this.charges.push({ id, at: dueAt });
  }

  async payout(id: string, dueAt: Date): Promise<void> {
    this.payouts.push({ id, at: dueAt });
  }
}

/** `CommerceMetrics`, the two settlement recorders. */
export class FakeMetrics {
  readonly payouts: string[] = [];
  readonly lags: { stage: string; seconds: number }[] = [];

  recordSettlementPayout(outcome: string): void {
    this.payouts.push(outcome);
  }

  recordSettlementLag(stage: string, seconds: number): void {
    this.lags.push({ stage, seconds });
  }
}

/** `BillingService`: who has a saved card, and the customer. */
export class FakeBilling {
  readonly methods = new Map<string, string>();
  readonly frozen = new Set<string>();
  failCustomer = false;

  async defaultMethodProviderId(userId: string): Promise<string | null> {
    return this.methods.get(userId) ?? null;
  }

  async ensureCustomer(userId: string): Promise<string> {
    if (this.failCustomer) throw new Error('stripe customer down');
    return `cus_${userId.slice(0, 4)}`;
  }

  async assertNotFrozen(userId: string): Promise<void> {
    if (this.frozen.has(userId)) throw new Error('frozen');
  }
}

/** `ConnectService.accountFor`. */
export class FakeConnect {
  readonly accounts = new Map<string, { stripeAccountId: string; payoutsEnabled: boolean }>();

  payable(businessId = VENUE, enabled = true): this {
    this.accounts.set(businessId, {
      stripeAccountId: `acct_${businessId}`,
      payoutsEnabled: enabled,
    });
    return this;
  }

  async accountFor(
    _ownerType: string,
    ownerId: string,
  ): Promise<{ stripeAccountId: string; payoutsEnabled: boolean } | null> {
    return this.accounts.get(ownerId) ?? null;
  }
}

/** `RefundService.refund`. */
export class FakeRefunds {
  readonly issued: Record<string, unknown>[] = [];
  fail = false;

  async refund(args: Record<string, unknown>): Promise<unknown> {
    if (this.fail) throw new Error('refund failed');
    this.issued.push(args);
    return { id: 'refund' };
  }
}

/** `FEE_ENGINE.resolveFee`. */
export class FakeFees {
  fee = 0;
  rowId: string | null = null;
  error: Error | null = null;

  async resolveFee(
    _context: unknown,
    _amount: number,
  ): Promise<{ feeAmount: number; row: { id: string } | null }> {
    if (this.error !== null) throw this.error;
    return { feeAmount: this.fee, row: this.rowId === null ? null : { id: this.rowId } };
  }
}

/** `COST_SHARE_SETTLEMENT`. */
export class FakeCostShare {
  terms: SettlementTerms | undefined = undefined;
  failTerms = false;
  organizer = false;
  failOrganizes = false;
  contacts: { participantId: string; email: string | null; phone: string | null }[] = [];

  async termsFor(): Promise<SettlementTerms | undefined> {
    if (this.failTerms) throw new Error('costshare down');
    return this.terms;
  }

  async contactsFor(): Promise<typeof this.contacts> {
    return this.contacts;
  }

  async organizes(): Promise<boolean> {
    if (this.failOrganizes) throw new Error('costshare down');
    return this.organizer;
  }
}

export function termsOf(overrides: Partial<SettlementTerms> = {}): SettlementTerms {
  return {
    eventId: EVENT,
    type: 'meetup',
    title: 'Friday dinner',
    currency: 'GBP',
    finalCostMinor: 10_000,
    scheme: 'EQUAL',
    organizerUserId: ORGANIZER,
    venueBusinessId: VENUE,
    startsAt: at(24),
    durationMin: 120,
    confirmedAt: at(-48),
    decidedByRps: false,
    parties: [
      { party: 'organizer', participantId: null, userId: ORGANIZER, name: 'Olive', pct: 50 },
      { party: 'participant', participantId: PARTICIPANT, userId: PAYER, name: 'Pat', pct: 50 },
    ],
    ...overrides,
  } as SettlementTerms;
}

/** `BusinessService.get`. */
export class FakeBusinesses {
  readonly rows = new Map<string, Record<string, unknown>>();
  fail = false;

  venue(id = VENUE, extra: Record<string, unknown> = {}): this {
    this.rows.set(id, {
      id,
      name: 'The Venue',
      address: { country: 'GB' },
      venuePricing: { depositPct: 20 },
      ...extra,
    });
    return this;
  }

  async get(id: string): Promise<Record<string, unknown>> {
    if (this.fail) throw new Error('business down');
    const row = this.rows.get(id);
    if (row === undefined) throw new Error('not found');
    return row;
  }
}
