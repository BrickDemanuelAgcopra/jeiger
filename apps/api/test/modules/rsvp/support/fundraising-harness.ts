/**
 * An in-memory `FundraisingStore` and the collaborators the fundraising
 * services take, for fake-clock tests of whole campaigns (P103b).
 *
 * `FakeDuesStore`'s rules: rows live in maps and are **cloned on every read and
 * write**, a transaction that throws restores them, and every transition is
 * recorded. It holds the two properties the migration's UNIQUEs give — one
 * donation per payment, one open pledge per person per campaign — and computes
 * totals with the contracts function; that the SQL agrees is
 * `fundraising.integration.test.ts`'s.
 */

import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import {
  configKey,
  fundraisingTotals,
  type DonationStatus,
  type FundraisingCampaignStatus,
  type FundraisingTransitionActor,
  type PledgeStatus,
  type Transaction,
  type TransactionStatus,
} from '@jeiger/contracts';

import { DonationSettlementService } from '../../../../src/modules/rsvp/fundraising/donation-settlement.service.js';
import { FundraisingCampaignService } from '../../../../src/modules/rsvp/fundraising/fundraising-campaign.service.js';
import { FundraisingDonorService } from '../../../../src/modules/rsvp/fundraising/fundraising-donor.service.js';
import { FundraisingPayoutService } from '../../../../src/modules/rsvp/fundraising/fundraising-payout.service.js';
import type {
  DonationRow,
  FundraisingCampaignRow,
  FundraisingTransitionRow,
  PledgeRow,
} from '../../../../src/modules/rsvp/fundraising/fundraising.entity.js';
import type {
  CampaignPatch,
  DonationPatch,
  NewCampaign,
  NewDonation,
  NewPledge,
  PledgePatch,
} from '../../../../src/modules/rsvp/fundraising/fundraising.store.js';
import type { DonationCheckoutResult } from '../../../../src/modules/commerce/donations/donation-billing.port.js';
import type { RsvpActor } from '../../../../src/modules/rsvp/rsvp.types.js';

const clone = <T>(value: T): T => structuredClone(value);
const MANAGER = {} as never;
const n = (minor: string | null): number => (minor === null ? 0 : Number(minor));

export class FakeFundraisingStore {
  readonly campaigns = new Map<string, FundraisingCampaignRow>();
  readonly donations = new Map<string, DonationRow>();
  readonly pledges = new Map<string, PledgeRow>();
  readonly transitions: FundraisingTransitionRow[] = [];
  /** The clock rows are stamped with. */
  clock = new Date('2026-11-01T00:00:00.000Z');

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    const snapshot = {
      campaigns: clone([...this.campaigns]),
      donations: clone([...this.donations]),
      pledges: clone([...this.pledges]),
      transitions: this.transitions.length,
    };
    try {
      return await work(MANAGER);
    } catch (error) {
      this.campaigns.clear();
      for (const [k, v] of snapshot.campaigns) this.campaigns.set(k, v);
      this.donations.clear();
      for (const [k, v] of snapshot.donations) this.donations.set(k, v);
      this.pledges.clear();
      for (const [k, v] of snapshot.pledges) this.pledges.set(k, v);
      this.transitions.length = snapshot.transitions;
      throw error;
    }
  }

  private log(row: Omit<FundraisingTransitionRow, 'id' | 'at'>): void {
    this.transitions.push({ ...row, id: randomUUID(), at: new Date(this.clock) });
  }

  /* -------------------------------------------------------------- campaigns */

  async findCampaign(id: string) {
    return clone(this.campaigns.get(id) ?? null);
  }

  async findCampaignByEvent(eventId: string) {
    return clone([...this.campaigns.values()].find((c) => c.eventId === eventId) ?? null);
  }

  async findCampaignForUpdate(_manager: never, id: string) {
    return this.findCampaign(id);
  }

  async insertCampaign(_manager: never, input: NewCampaign) {
    const row: FundraisingCampaignRow = {
      id: randomUUID(),
      status: 'active',
      closedAt: null,
      cancelledAt: null,
      payoutStatus: 'none',
      payoutDueAt: null,
      payoutTransactionId: null,
      payoutAmountMinor: null,
      paidOutAt: null,
      payoutFailureReason: null,
      createdAt: new Date(this.clock),
      updatedAt: new Date(this.clock),
      ...clone(input),
    };
    this.campaigns.set(row.id, row);
    return clone(row);
  }

  async patchCampaign(_manager: never, id: string, patch: CampaignPatch) {
    const row = this.campaigns.get(id);
    if (row) this.campaigns.set(id, { ...row, ...clone(patch), updatedAt: new Date(this.clock) });
  }

  async transitionCampaign(
    manager: never,
    campaign: FundraisingCampaignRow,
    to: FundraisingCampaignStatus,
    actorType: FundraisingTransitionActor,
    actorId: string | null,
    reason: string,
    patch: CampaignPatch = {},
  ) {
    await this.patchCampaign(manager, campaign.id, patch);
    const row = this.campaigns.get(campaign.id);
    if (row) this.campaigns.set(campaign.id, { ...row, status: to });
    this.log({
      campaignId: campaign.id,
      donationId: null,
      pledgeId: null,
      subject: 'campaign',
      fromStatus: campaign.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  async dueClosures(now: Date, limit: number) {
    return clone(
      [...this.campaigns.values()]
        .filter((c) => c.status === 'active' && c.deadline.getTime() <= now.getTime())
        .slice(0, limit),
    );
  }

  async duePayouts(now: Date, limit: number) {
    return clone(
      [...this.campaigns.values()]
        .filter(
          (c) =>
            c.status === 'closed' &&
            (c.payoutStatus === 'none' || c.payoutStatus === 'failed') &&
            c.payoutDueAt !== null &&
            c.payoutDueAt.getTime() <= now.getTime(),
        )
        .slice(0, limit),
    );
  }

  /* -------------------------------------------------------------- donations */

  async findDonation(id: string) {
    return clone(this.donations.get(id) ?? null);
  }

  async findDonationForUpdate(_manager: never, id: string) {
    return this.findDonation(id);
  }

  async findDonationByTransaction(transactionId: string) {
    return clone(
      [...this.donations.values()].find((d) => d.transactionId === transactionId) ?? null,
    );
  }

  async insertDonation(_manager: never, input: NewDonation) {
    const row: DonationRow = {
      id: randomUUID(),
      status: 'pending',
      transactionId: null,
      refundedMinor: '0',
      refundTransactionId: null,
      refundRequestedAt: null,
      paidAt: null,
      createdAt: new Date(this.clock),
      updatedAt: new Date(this.clock),
      ...clone(input),
    };
    this.donations.set(row.id, row);
    return clone(row);
  }

  async patchDonation(_manager: never, id: string, patch: DonationPatch) {
    const row = this.donations.get(id);
    if (!row) return;
    if (
      patch.transactionId != null &&
      [...this.donations.values()].some(
        (d) => d.id !== id && d.transactionId === patch.transactionId,
      )
    ) {
      // The migration's UNIQUE (transaction_id).
      throw Object.assign(new Error('duplicate transaction_id'), { code: '23505' });
    }
    this.donations.set(id, { ...row, ...clone(patch), updatedAt: new Date(this.clock) });
  }

  async transitionDonation(
    manager: never,
    donation: DonationRow,
    to: DonationStatus,
    actorType: FundraisingTransitionActor,
    actorId: string | null,
    reason: string,
    patch: DonationPatch = {},
  ) {
    await this.patchDonation(manager, donation.id, patch);
    const row = this.donations.get(donation.id);
    if (row) this.donations.set(donation.id, { ...row, status: to });
    this.log({
      campaignId: donation.campaignId,
      donationId: donation.id,
      pledgeId: null,
      subject: 'donation',
      fromStatus: donation.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  private donationList(filter: (d: DonationRow) => boolean): DonationRow[] {
    return clone(
      [...this.donations.values()]
        .filter(filter)
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    );
  }

  async donationsForCampaign(campaignId: string, limit: number) {
    return this.donationList((d) => d.campaignId === campaignId).slice(0, limit);
  }

  async donationsOf(campaignId: string, userId: string) {
    return this.donationList((d) => d.campaignId === campaignId && d.donorUserId === userId);
  }

  async donationsForUser(userId: string) {
    return this.donationList((d) => d.donorUserId === userId);
  }

  async stalePending(before: Date, limit: number) {
    return this.donationList(
      (d) => d.status === 'pending' && d.createdAt.getTime() <= before.getTime(),
    ).slice(0, limit);
  }

  async stuckRefunds(before: Date, limit: number) {
    return this.donationList(
      (d) => d.refundRequestedAt !== null && d.refundRequestedAt.getTime() <= before.getTime(),
    ).slice(0, limit);
  }

  async owedOnCancelled(limit: number) {
    return this.donationList((d) => {
      const c = this.campaigns.get(d.campaignId);
      return (
        c?.status === 'cancelled' &&
        (c.payoutStatus === 'none' || c.payoutStatus === 'failed') &&
        d.status === 'paid' &&
        d.refundRequestedAt === null
      );
    }).slice(0, limit);
  }

  async paidDonationsOf(campaignId: string, limit: number) {
    return this.donationList((d) => d.campaignId === campaignId && d.status === 'paid').slice(
      0,
      limit,
    );
  }

  async donorList(campaignId: string, limit: number, offset: number) {
    const all = this.donationList(
      (d) => d.campaignId === campaignId && (d.status === 'paid' || d.status === 'disputed'),
    );
    return { items: all.slice(offset, offset + limit), total: all.length };
  }

  async payoutFacts(_manager: never, campaignId: string) {
    const rows = [...this.donations.values()].filter((d) => d.campaignId === campaignId);
    return {
      proceedsMinor: rows
        .filter((d) => d.status === 'paid')
        .reduce((s, d) => s + n(d.amountMinor), 0),
      disputed: rows.filter((d) => d.status === 'disputed').length,
      pending: rows.filter((d) => d.status === 'pending').length,
      refundsInFlight: rows.filter((d) => d.refundRequestedAt !== null).length,
    };
  }

  /* ---------------------------------------------------------------- pledges */

  async findPledge(id: string) {
    return clone(this.pledges.get(id) ?? null);
  }

  async findPledgeForUpdate(_manager: never, id: string) {
    return this.findPledge(id);
  }

  async openPledgeOf(campaignId: string, userId: string) {
    return clone(
      [...this.pledges.values()].find(
        (p) => p.campaignId === campaignId && p.pledgerUserId === userId && p.status === 'open',
      ) ?? null,
    );
  }

  async insertPledge(_manager: never, input: NewPledge) {
    if (
      [...this.pledges.values()].some(
        (p) =>
          p.campaignId === input.campaignId &&
          p.pledgerUserId === input.pledgerUserId &&
          p.status === 'open',
      )
    ) {
      return null;
    }
    const row: PledgeRow = {
      id: randomUUID(),
      status: 'open',
      remindedAt: null,
      fulfilledDonationId: null,
      createdAt: new Date(this.clock),
      updatedAt: new Date(this.clock),
      ...clone(input),
    };
    this.pledges.set(row.id, row);
    return clone(row);
  }

  async patchPledge(_manager: never, id: string, patch: PledgePatch) {
    const row = this.pledges.get(id);
    if (row) this.pledges.set(id, { ...row, ...clone(patch) });
  }

  async transitionPledge(
    manager: never,
    pledge: PledgeRow,
    to: PledgeStatus,
    actorType: FundraisingTransitionActor,
    actorId: string | null,
    reason: string,
    patch: PledgePatch = {},
  ) {
    await this.patchPledge(manager, pledge.id, patch);
    const row = this.pledges.get(pledge.id);
    if (row) this.pledges.set(pledge.id, { ...row, status: to });
    this.log({
      campaignId: pledge.campaignId,
      donationId: null,
      pledgeId: pledge.id,
      subject: 'pledge',
      fromStatus: pledge.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  async pledgesForCampaign(campaignId: string, limit: number) {
    return clone([...this.pledges.values()].filter((p) => p.campaignId === campaignId)).slice(
      0,
      limit,
    );
  }

  async openPledgesOf(campaignId: string) {
    return clone(
      [...this.pledges.values()].filter((p) => p.campaignId === campaignId && p.status === 'open'),
    );
  }

  async pledgesForUser(userId: string) {
    return clone([...this.pledges.values()].filter((p) => p.pledgerUserId === userId));
  }

  async dueReminders(now: Date, limit: number) {
    return clone(
      [...this.pledges.values()].filter(
        (p) =>
          p.status === 'open' &&
          p.remindedAt === null &&
          p.remindAt !== null &&
          p.remindAt.getTime() <= now.getTime(),
      ),
    ).slice(0, limit);
  }

  async rescheduleReminders(_manager: never, campaignId: string, remindAt: Date | null) {
    for (const [id, p] of this.pledges) {
      if (p.campaignId === campaignId && p.status === 'open' && p.remindedAt === null) {
        this.pledges.set(id, { ...p, remindAt: clone(remindAt) });
      }
    }
  }

  /* ----------------------------------------------------------------- totals */

  async totalsFor(campaignId: string, goalMinor: number) {
    return fundraisingTotals(
      goalMinor,
      [...this.donations.values()]
        .filter((d) => d.campaignId === campaignId)
        .map((d) => ({
          id: d.id,
          status: d.status,
          amountMinor: n(d.amountMinor),
          feeMinor: n(d.feeMinor),
          refundedMinor: n(d.refundedMinor),
          donorUserId: d.donorUserId,
        })),
      [...this.pledges.values()]
        .filter((p) => p.campaignId === campaignId)
        .map((p) => ({ status: p.status, amountMinor: n(p.amountMinor) })),
    );
  }

  async adminList(filter: { limit: number; offset: number }) {
    const all = this.donationList(() => true);
    return { items: all.slice(filter.offset, filter.offset + filter.limit), total: all.length };
  }
}

/** A ledger whose rows a test moves the way Stripe's webhooks would. */
export class FakeLedger {
  readonly rows = new Map<string, Transaction>();

  record(amount: number, status: TransactionStatus): Transaction {
    const id = randomUUID();
    const row = {
      id,
      type: 'donation',
      status,
      amount,
      refundedAmount: 0,
    } as unknown as Transaction;
    this.rows.set(id, row);
    return row;
  }

  set(id: string, status: TransactionStatus, refundedAmount?: number): void {
    const row = this.rows.get(id);
    if (row !== undefined) {
      this.rows.set(id, {
        ...row,
        status,
        ...(refundedAmount === undefined ? {} : { refundedAmount }),
      });
    }
  }

  findById = vi.fn(async (id: string) => this.rows.get(id) ?? null);
}

/** Scripted on-session checkouts and Stripe-first refunds. */
export class FakeBilling {
  checkoutStatus: DonationCheckoutResult['status'] = 'requires_action';
  refuseRefund = false;
  readonly checkouts: { amount: number; feeAmount: number; key: string; transactionId: string }[] =
    [];
  readonly refunds: { transactionId: string; amount: number }[] = [];

  constructor(private readonly ledger: FakeLedger) {}

  checkout = vi.fn(
    async (request: { amount: number; feeAmount: number; idempotencyKey: string }) => {
      const ledgerStatus: TransactionStatus =
        this.checkoutStatus === 'succeeded'
          ? 'succeeded'
          : this.checkoutStatus === 'cancelled'
            ? 'cancelled'
            : this.checkoutStatus;
      const row = this.ledger.record(request.amount, ledgerStatus);
      this.checkouts.push({
        amount: request.amount,
        feeAmount: request.feeAmount,
        key: request.idempotencyKey,
        transactionId: row.id,
      });
      return {
        transactionId: row.id,
        status: this.checkoutStatus,
        clientSecret: this.checkoutStatus === 'succeeded' ? null : 'pi_secret',
      } satisfies DonationCheckoutResult;
    },
  );

  refund = vi.fn(async (transactionId: string, amount: number) => {
    if (this.refuseRefund) {
      const { DonationBillingRejectedError } =
        await import('../../../../src/modules/commerce/donations/donation-billing.port.js');
      throw new DonationBillingRejectedError('not_refundable', 'Stripe said no.');
    }
    this.refunds.push({ transactionId, amount });
    this.ledger.set(transactionId, 'refunded', amount);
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

export const EVENT = '5d1e7a64-6c5b-4b5e-9a39-2d5f7c0e1a02';
export const ORGANIZER = 'a1d0c6e2-3b6f-4e0a-8f1e-1c2b3d4e5f60';
export const DONOR = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';
export const DONOR_TWO = 'd4c3b2a1-0f9e-4d8c-b7a6-1f2e3d4c5b6a';

export function actorOf(userId: string, country = 'CA'): RsvpActor {
  return { userId, entitlement: { country } as never, flags: { country } as never };
}

export interface FundraisingHarnessOptions {
  readonly config?: Record<string, unknown>;
  readonly payable?: boolean;
  readonly flag?: boolean;
  readonly feeExempt?: boolean;
  /** Basis points of the gift the fee engine charges. */
  readonly feeBps?: number;
  readonly eventType?: string;
}

/** Every fundraising service, wired to the fakes above. */
export function fundraisingHarness(options: FundraisingHarnessOptions = {}) {
  const store = new FakeFundraisingStore();
  const ledger = new FakeLedger();
  const billing = new FakeBilling(ledger);
  const config = fakeConfig(options.config);
  const facts = {
    eventId: EVENT,
    type: options.eventType ?? 'fundraising',
    status: 'published',
    groupId: null,
    organizerUserId: ORGANIZER as string | null,
    title: 'River clean-up',
    startsAt: new Date('2026-12-20T18:00:00.000Z'),
    durationMin: 120,
    timezone: 'UTC',
    cancelReason: null,
    isPaid: false,
    currency: 'CAD',
  };
  const events = {
    factsFor: vi.fn(async () => facts),
    visibleTo: vi.fn(async () => facts),
    roleOf: vi.fn(async (userId: string) => (userId === ORGANIZER ? 'editor' : 'none')),
  };
  const timers = {
    scheduleClose: vi.fn(async () => true),
    scheduleSettle: vi.fn(async () => true),
    schedulePayout: vi.fn(async () => true),
  };
  const notifier = {
    received: vi.fn(async () => undefined),
    refunded: vi.fn(async () => undefined),
    pledgeReminder: vi.fn(async () => undefined),
    payoutSent: vi.fn(async () => undefined),
  };
  const fees = {
    resolveFee: vi.fn(async (_query: unknown, base: number) => {
      const feeAmount = Math.round((base * (options.feeBps ?? 500)) / 10_000);
      return { feeAmount, rawAmount: feeAmount, clampedBy: null, row: { id: 'fee-row' } };
    }),
  };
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
  const stripe = { createTransfer: vi.fn(async () => ({ id: `tr_${randomUUID()}` })) };
  let payoutLedgerId = 0;
  const payoutLedger = {
    record: vi.fn(async () => ({ id: `payout-${(payoutLedgerId += 1)}` })),
    advance: vi.fn(async () => null),
  };
  const restrictions = { isRestricted: vi.fn(async () => false) };
  const flags = { isOn: vi.fn(async () => options.flag ?? true) };
  const resolver = { can: vi.fn(async () => ({ allowed: options.feeExempt ?? false })) };
  const audit = { record: vi.fn(async () => undefined) };
  const names = {
    displayNamesOf: vi.fn(
      async () =>
        new Map([
          [DONOR, 'Donor One'],
          [DONOR_TWO, 'Donor Two'],
        ]),
    ),
  };

  const settlement = new DonationSettlementService(
    store as never,
    notifier as never,
    billing as never,
    ledger as never,
    config as never,
  );
  const payouts = new FundraisingPayoutService(
    store as never,
    events as never,
    payoutAccounts as never,
    payoutLedger as never,
    stripe as never,
    notifier as never,
  );
  const campaigns = new FundraisingCampaignService(
    store as never,
    settlement,
    payouts,
    timers as never,
    notifier as never,
    events as never,
    names as never,
    config as never,
    audit as never,
  );
  const donors = new FundraisingDonorService(
    store as never,
    settlement,
    timers as never,
    billing as never,
    events as never,
    payoutAccounts as never,
    restrictions as never,
    fees as never,
    names as never,
    flags as never,
    resolver as never,
    config as never,
  );

  return {
    store,
    ledger,
    billing,
    config,
    facts,
    events,
    timers,
    notifier,
    fees,
    stripe,
    payoutLedger,
    payoutAccounts,
    flags,
    audit,
    names,
    settlement,
    payouts,
    campaigns,
    donors,
  };
}
