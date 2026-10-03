/**
 * An in-memory `DuesStore` and the collaborators the dues services take, for
 * fake-clock tests of whole cycles (P103a).
 *
 * The store keeps rows in maps and **clones on every read and write**, as a
 * database would: a service that mutated a row it read and forgot to write it
 * back would pass against shared objects and fail against PostgreSQL. It holds
 * the one property the migration's UNIQUE gives — one charge per
 * `(dues_id, period_start)` — and records every transition, so a test can read
 * the log the way the append-only table would show it. The SQL itself (the
 * CHECKs, the trigger, the race) is `dues.integration.test.ts`'s.
 */

import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import {
  configKey,
  LIVE_MEMBER_DUES_STATUSES,
  type DuesChargeStatus,
  type DuesTransitionActor,
  type MemberDuesStatus,
  type Transaction,
  type TransactionStatus,
} from '@jeiger/contracts';

import { DuesCycleService } from '../../../../src/modules/rsvp/dues/dues-cycle.service.js';
import { DuesMemberService } from '../../../../src/modules/rsvp/dues/dues-member.service.js';
import { DuesOrganizerService } from '../../../../src/modules/rsvp/dues/dues-organizer.service.js';
import { DuesPayoutService } from '../../../../src/modules/rsvp/dues/dues-payout.service.js';
import type {
  DuesChargeRow,
  DuesTransitionRow,
  GroupDuesPlanRow,
  MemberDuesRow,
} from '../../../../src/modules/rsvp/dues/dues.entity.js';
import type {
  ChargePatch,
  DuesPatch,
  NewCharge,
  NewDues,
  PlanWrite,
} from '../../../../src/modules/rsvp/dues/dues.store.js';
import type {
  DuesChargeOutcome,
  DuesCheckoutResult,
} from '../../../../src/modules/commerce/dues/dues-billing.port.js';
import type { RsvpActor } from '../../../../src/modules/rsvp/rsvp.types.js';

const clone = <T>(value: T): T => structuredClone(value);
const collected = (c: DuesChargeRow): boolean => c.status === 'paid' || c.status === 'disputed';
const MANAGER = {} as never;

export class FakeDuesStore {
  readonly plans = new Map<string, GroupDuesPlanRow>();
  readonly dues = new Map<string, MemberDuesRow>();
  readonly charges = new Map<string, DuesChargeRow>();
  readonly transitions: DuesTransitionRow[] = [];
  /** The clock rows are stamped with; a test moves it with the fake `now`. */
  clock = new Date('2026-01-01T00:00:00.000Z');

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    // All-or-nothing, as the database's would be: a throw restores the maps.
    const snapshot = {
      plans: clone([...this.plans]),
      dues: clone([...this.dues]),
      charges: clone([...this.charges]),
      transitions: this.transitions.length,
    };
    try {
      return await work(MANAGER);
    } catch (error) {
      this.plans.clear();
      for (const [k, v] of snapshot.plans) this.plans.set(k, v);
      this.dues.clear();
      for (const [k, v] of snapshot.dues) this.dues.set(k, v);
      this.charges.clear();
      for (const [k, v] of snapshot.charges) this.charges.set(k, v);
      this.transitions.length = snapshot.transitions;
      throw error;
    }
  }

  /* plans */
  async findPlan(groupId: string): Promise<GroupDuesPlanRow | null> {
    const row = [...this.plans.values()].find((plan) => plan.groupId === groupId);
    return row === undefined ? null : clone(row);
  }
  async upsertPlan(_m: never, plan: PlanWrite): Promise<GroupDuesPlanRow> {
    const existing = [...this.plans.values()].find((row) => row.groupId === plan.groupId);
    const row: GroupDuesPlanRow = {
      id: existing?.id ?? randomUUID(),
      createdAt: existing?.createdAt ?? this.clock,
      updatedAt: this.clock,
      ...plan,
    };
    this.plans.set(row.id, clone(row));
    return clone(row);
  }

  /* dues */
  async findDues(id: string): Promise<MemberDuesRow | null> {
    const row = this.dues.get(id);
    return row === undefined ? null : clone(row);
  }
  async findDuesForUpdate(_m: never, id: string): Promise<MemberDuesRow | null> {
    return this.findDues(id);
  }
  async findDuesFor(groupId: string, userId: string): Promise<MemberDuesRow | null> {
    const row = [...this.dues.values()].find((d) => d.groupId === groupId && d.userId === userId);
    return row === undefined ? null : clone(row);
  }
  async insertDues(_m: never, dues: NewDues): Promise<MemberDuesRow> {
    const row: MemberDuesRow = {
      id: randomUUID(),
      cancelAtPeriodEnd: false,
      waiveNextPeriod: false,
      cancelledAt: null,
      createdAt: this.clock,
      updatedAt: this.clock,
      ...dues,
    };
    this.dues.set(row.id, clone(row));
    return clone(row);
  }
  async patchDues(_m: never, id: string, patch: DuesPatch): Promise<void> {
    const row = this.dues.get(id);
    if (row !== undefined) this.dues.set(id, { ...row, ...clone(patch), updatedAt: this.clock });
  }
  async transitionDues(
    _m: never,
    dues: MemberDuesRow,
    to: MemberDuesStatus,
    actorType: DuesTransitionActor,
    actorId: string | null,
    reason: string,
    patch: DuesPatch = {},
  ): Promise<void> {
    await this.patchDues(MANAGER, dues.id, { ...patch });
    const row = this.dues.get(dues.id);
    if (row !== undefined) this.dues.set(dues.id, { ...row, status: to });
    this.log(dues.id, null, 'dues', dues.status, to, actorType, actorId, reason);
  }
  async liveDuesInGroup(groupId: string): Promise<MemberDuesRow[]> {
    return [...this.dues.values()]
      .filter((d) => d.groupId === groupId && LIVE_MEMBER_DUES_STATUSES.includes(d.status))
      .map(clone);
  }
  async duesForUser(userId: string): Promise<MemberDuesRow[]> {
    return [...this.dues.values()].filter((d) => d.userId === userId).map(clone);
  }
  async duesForGroup(groupId: string): Promise<MemberDuesRow[]> {
    return [...this.dues.values()].filter((d) => d.groupId === groupId).map(clone);
  }
  async dueRenewals(now: Date): Promise<MemberDuesRow[]> {
    return [...this.dues.values()]
      .filter(
        (d) =>
          (d.status === 'trialing' || d.status === 'active') &&
          d.nextChargeAt !== null &&
          d.nextChargeAt <= now,
      )
      .map(clone);
  }
  async dueReminders(now: Date): Promise<MemberDuesRow[]> {
    return [...this.dues.values()]
      .filter((d) => d.nextReminderAt !== null && d.nextReminderAt <= now)
      .map(clone);
  }
  async stalePending(before: Date): Promise<MemberDuesRow[]> {
    return [...this.dues.values()]
      .filter((d) => d.status === 'pending' && d.updatedAt <= before)
      .map(clone);
  }
  async countByStatus(groupId: string): Promise<Map<MemberDuesStatus, number>> {
    const counts = new Map<MemberDuesStatus, number>();
    for (const d of this.dues.values()) {
      if (d.groupId === groupId) counts.set(d.status, (counts.get(d.status) ?? 0) + 1);
    }
    return counts;
  }

  /* charges */
  async findCharge(id: string): Promise<DuesChargeRow | null> {
    const row = this.charges.get(id);
    return row === undefined ? null : clone(row);
  }
  async findChargeForUpdate(_m: never, id: string): Promise<DuesChargeRow | null> {
    return this.findCharge(id);
  }
  async findChargeByTransaction(transactionId: string): Promise<DuesChargeRow | null> {
    const row = [...this.charges.values()].find(
      (c) => c.transactionId === transactionId || c.paidTransactionId === transactionId,
    );
    return row === undefined ? null : clone(row);
  }
  async openChargeFor(duesId: string): Promise<DuesChargeRow | null> {
    const row = [...this.charges.values()]
      .filter((c) => c.duesId === duesId && c.status === 'open')
      .toSorted((a, b) => b.periodStart.getTime() - a.periodStart.getTime())[0];
    return row === undefined ? null : clone(row);
  }
  async openChargesFor(duesIds: readonly string[]): Promise<DuesChargeRow[]> {
    return [...this.charges.values()]
      .filter((c) => duesIds.includes(c.duesId) && c.status === 'open')
      .map(clone);
  }
  async insertCharge(_m: never, charge: NewCharge): Promise<DuesChargeRow | null> {
    const taken = [...this.charges.values()].some(
      (c) => c.duesId === charge.duesId && c.periodStart.getTime() === charge.periodStart.getTime(),
    );
    if (taken) return null; // ON CONFLICT (dues_id, period_start) DO NOTHING
    const row: DuesChargeRow = {
      id: randomUUID(),
      status: 'open',
      attempts: 0,
      lastAttemptAt: null,
      nextRetryAt: null,
      transactionId: null,
      paidTransactionId: null,
      refundedMinor: '0',
      refundTransactionId: null,
      paidAt: null,
      waivedBy: null,
      waiveNote: null,
      payoutStatus: 'none',
      payoutDueAt: null,
      payoutTransactionId: null,
      paidOutAt: null,
      payoutFailureReason: null,
      createdAt: this.clock,
      updatedAt: this.clock,
      ...charge,
    };
    this.charges.set(row.id, clone(row));
    return clone(row);
  }
  async patchCharge(_m: never, id: string, patch: ChargePatch): Promise<void> {
    const row = this.charges.get(id);
    if (row !== undefined) this.charges.set(id, { ...row, ...clone(patch), updatedAt: this.clock });
  }
  async transitionCharge(
    _m: never,
    charge: DuesChargeRow,
    to: DuesChargeStatus,
    actorType: DuesTransitionActor,
    actorId: string | null,
    reason: string,
    patch: ChargePatch = {},
  ): Promise<void> {
    await this.patchCharge(MANAGER, charge.id, patch);
    const row = this.charges.get(charge.id);
    if (row !== undefined) this.charges.set(charge.id, { ...row, status: to });
    this.log(charge.duesId, charge.id, 'charge', charge.status, to, actorType, actorId, reason);
  }
  async chargesForGroup(groupId: string): Promise<DuesChargeRow[]> {
    return [...this.charges.values()].filter((c) => c.groupId === groupId).map(clone);
  }
  async chargesForPayer(userId: string): Promise<DuesChargeRow[]> {
    return [...this.charges.values()].filter((c) => c.payerUserId === userId).map(clone);
  }
  async dueRetries(now: Date): Promise<DuesChargeRow[]> {
    return [...this.charges.values()]
      .filter((c) => c.status === 'open' && c.nextRetryAt !== null && c.nextRetryAt <= now)
      .map(clone);
  }
  async inFlight(before: Date): Promise<DuesChargeRow[]> {
    return [...this.charges.values()]
      .filter(
        (c) =>
          c.status === 'open' &&
          c.transactionId !== null &&
          c.lastAttemptAt !== null &&
          c.lastAttemptAt <= before,
      )
      .map(clone);
  }
  async duePayouts(now: Date): Promise<DuesChargeRow[]> {
    return [...this.charges.values()]
      .filter(
        (c) =>
          c.status === 'paid' &&
          (c.payoutStatus === 'none' || c.payoutStatus === 'failed') &&
          c.payoutDueAt !== null &&
          c.payoutDueAt <= now,
      )
      .map(clone);
  }

  /** `DuesStore.totalsFor`'s SQL, restated over the map. */
  async totalsFor(groupId: string) {
    const rows = [...this.charges.values()].filter((c) => c.groupId === groupId);
    const sum = (pick: (c: DuesChargeRow) => string, keep: (c: DuesChargeRow) => boolean) =>
      rows.filter(keep).reduce((total, c) => total + Number(pick(c)), 0);
    return {
      currency: rows[0]?.currency ?? null,
      collectedMinor: sum((c) => c.amountMinor, collected),
      feeMinor: sum((c) => c.feeMinor, collected),
      refundedMinor: sum(
        (c) => c.refundedMinor,
        (c) => c.status === 'refunded',
      ),
      unpaidMinor: sum(
        (c) => c.totalMinor,
        (c) => c.status === 'open',
      ),
      paidOutMinor: sum(
        (c) => c.amountMinor,
        (c) => c.payoutStatus === 'paid',
      ),
      awaitingPayoutMinor: sum(
        (c) => c.amountMinor,
        (c) => c.status === 'paid' && c.payoutStatus !== 'paid',
      ),
    };
  }

  /** Every charge of one member, oldest period first. */
  chargesOf(duesId: string): DuesChargeRow[] {
    return [...this.charges.values()]
      .filter((c) => c.duesId === duesId)
      .toSorted((a, b) => a.periodStart.getTime() - b.periodStart.getTime())
      .map(clone);
  }

  private log(
    duesId: string,
    chargeId: string | null,
    subject: 'dues' | 'charge',
    from: string,
    to: string,
    actorType: DuesTransitionActor,
    actorId: string | null,
    reason: string,
  ): void {
    this.transitions.push({
      id: randomUUID(),
      duesId,
      chargeId,
      subject,
      fromStatus: from,
      toStatus: to,
      actorType,
      actorId,
      reason,
      at: this.clock,
    });
  }
}

/** A ledger the fake billing writes to, so `settle` can read what it recorded. */
export class FakeLedger {
  readonly rows = new Map<string, Transaction>();

  record(amount: number, status: TransactionStatus): Transaction {
    const id = randomUUID();
    const row = {
      id,
      type: 'dues',
      status,
      amount,
      refundedAmount: 0,
    } as unknown as Transaction;
    this.rows.set(id, row);
    return row;
  }

  set(id: string, status: TransactionStatus): void {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, status });
  }

  findById = vi.fn(async (id: string) => this.rows.get(id) ?? null);
}

/** Scripted outcomes for the off-session renewals and the on-session checkouts. */
export class FakeBilling {
  /** What each `chargeSaved` answers, in order; the last repeats. */
  saved: ('succeeded' | 'failed' | 'pending' | 'no_method')[] = ['succeeded'];
  checkoutStatus: DuesCheckoutResult['status'] = 'succeeded';
  hasCard = true;
  readonly calls: { kind: 'saved' | 'checkout'; amount: number; feeAmount: number; key: string }[] =
    [];
  readonly refunds: { transactionId: string; amount: number }[] = [];

  constructor(private readonly ledger: FakeLedger) {}

  hasSavedMethod = vi.fn(async () => this.hasCard);

  chargeSaved = vi.fn(
    async (request: { amount: number; feeAmount: number; idempotencyKey: string }) => {
      const status = this.saved.length > 1 ? this.saved.shift() : this.saved[0];
      this.calls.push({
        kind: 'saved',
        amount: request.amount,
        feeAmount: request.feeAmount,
        key: request.idempotencyKey,
      });
      if (status === 'no_method')
        return { status, transactionId: null } satisfies DuesChargeOutcome;
      const ledgerStatus: TransactionStatus =
        status === 'succeeded' ? 'succeeded' : status === 'failed' ? 'failed' : 'pending';
      const row = this.ledger.record(request.amount, ledgerStatus);
      return {
        status: status ?? 'succeeded',
        transactionId: row.id,
        ...(status === 'failed' ? { code: 'card_declined' } : {}),
      } satisfies DuesChargeOutcome;
    },
  );

  checkout = vi.fn(
    async (request: { amount: number; feeAmount: number; idempotencyKey: string }) => {
      this.calls.push({
        kind: 'checkout',
        amount: request.amount,
        feeAmount: request.feeAmount,
        key: request.idempotencyKey,
      });
      const ledgerStatus: TransactionStatus =
        this.checkoutStatus === 'succeeded'
          ? 'succeeded'
          : this.checkoutStatus === 'cancelled'
            ? 'cancelled'
            : this.checkoutStatus;
      const row = this.ledger.record(request.amount, ledgerStatus);
      return {
        transactionId: row.id,
        status: this.checkoutStatus,
        clientSecret: this.checkoutStatus === 'requires_action' ? 'pi_secret' : null,
      } satisfies DuesCheckoutResult;
    },
  );

  refund = vi.fn(async (transactionId: string, amount: number) => {
    this.refunds.push({ transactionId, amount });
    this.ledger.set(transactionId, 'refunded');
    return { refundTransactionId: randomUUID(), amount };
  });
}

/** `ConfigStore.get` over the catalogued defaults, with per-test overrides. */
export function fakeConfig(overrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn(async (key: string) => {
      if (key in overrides) return overrides[key];
      const definition = configKey(key);
      if (definition === undefined || !('default' in definition)) {
        throw new Error(`no row for ${key}`);
      }
      return definition.default;
    }),
  };
}

export const GROUP = '7b1d7a64-6c5b-4b5e-9a39-2d5f7c0e1a01';
export const ORGANIZER = 'a1d0c6e2-3b6f-4e0a-8f1e-1c2b3d4e5f60';
export const MEMBER = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';

export function actorOf(userId: string, country = 'CA'): RsvpActor {
  return {
    userId,
    entitlement: { country } as never,
    flags: { country } as never,
  };
}

export interface DuesHarnessOptions {
  readonly config?: Record<string, unknown>;
  readonly members?: readonly string[];
  readonly payable?: boolean;
  readonly flag?: boolean;
  readonly feeExempt?: boolean;
  /** Basis points of the dues the fee engine charges. */
  readonly feeBps?: number;
}

/** Every dues service, wired to the fakes above. */
export function duesHarness(options: DuesHarnessOptions = {}) {
  const store = new FakeDuesStore();
  const ledger = new FakeLedger();
  const billing = new FakeBilling(ledger);
  const config = fakeConfig(options.config);
  const members = new Set(options.members ?? [MEMBER]);
  const timers = {
    scheduleRenewal: vi.fn(async () => true),
    scheduleRetry: vi.fn(async () => true),
    scheduleReminder: vi.fn(async () => true),
    scheduleSettle: vi.fn(async () => true),
    schedulePayout: vi.fn(async () => true),
  };
  const notifier = {
    renewalUpcoming: vi.fn(async () => undefined),
    paid: vi.fn(async () => undefined),
    paymentFailed: vi.fn(async () => undefined),
    lapsed: vi.fn(async () => undefined),
    waived: vi.fn(async () => undefined),
    refunded: vi.fn(async () => undefined),
    payoutSent: vi.fn(async () => undefined),
  };
  const fees = {
    resolveFee: vi.fn(async (_query: unknown, base: number) => {
      const feeAmount = Math.round((base * (options.feeBps ?? 400)) / 10_000);
      return { feeAmount, rawAmount: feeAmount, clampedBy: null, row: { id: 'fee-row' } };
    }),
  };
  const organizers = { primaryOrganizerOf: vi.fn(async () => ORGANIZER) };
  const payoutAccounts = {
    payableAccount: vi.fn(async () =>
      options.payable === false
        ? null
        : {
            ownerType: 'user',
            ownerId: ORGANIZER,
            stripeAccountId: 'acct_1',
            country: 'CA',
            defaultCurrency: 'cad',
          },
    ),
  };
  const stripe = {
    createTransfer: vi.fn(async () => ({ id: `tr_${randomUUID()}` })),
  };
  let payoutLedgerId = 0;
  const payoutLedger = {
    record: vi.fn(async () => ({ id: `payout-${(payoutLedgerId += 1)}` })),
    advance: vi.fn(async () => null),
    findById: ledger.findById,
  };
  const groups = {
    contextFor: vi.fn(async () => ({
      status: 'approved',
      visibility: 'public',
      name: 'Hikers',
      slug: 'hikers',
    })),
    isActiveMember: vi.fn(async (_groupId: string, userId: string) => members.has(userId)),
    activeMemberIds: vi.fn(async () => [...members]),
  };
  const restrictions = { isRestricted: vi.fn(async () => false) };
  const flags = { isOn: vi.fn(async () => options.flag ?? true) };
  const resolver = {
    can: vi.fn(async () => ({ allowed: options.feeExempt ?? false })),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const names = { displayNamesOf: vi.fn(async () => new Map([[MEMBER, 'Member One']])) };

  const payouts = new DuesPayoutService(
    store as never,
    payoutAccounts as never,
    payoutLedger as never,
    stripe as never,
    notifier as never,
  );
  const cycle = new DuesCycleService(
    store as never,
    timers as never,
    notifier as never,
    payouts,
    billing as never,
    ledger as never,
    fees as never,
    organizers as never,
    config as never,
  );
  const memberService = new DuesMemberService(
    store as never,
    cycle,
    billing as never,
    groups as never,
    organizers as never,
    payoutAccounts as never,
    restrictions as never,
    flags as never,
    resolver as never,
  );
  const organizerService = new DuesOrganizerService(
    store as never,
    cycle,
    timers as never,
    notifier as never,
    billing as never,
    groups as never,
    organizers as never,
    payoutAccounts as never,
    names as never,
    config as never,
    audit as never,
  );

  return {
    store,
    ledger,
    billing,
    config,
    timers,
    notifier,
    fees,
    stripe,
    groups,
    flags,
    members,
    payouts,
    cycle,
    memberService,
    organizerService,
    audit,
    payoutLedger,
  };
}
