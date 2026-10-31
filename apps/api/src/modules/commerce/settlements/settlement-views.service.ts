/**
 * The four ways a settlement is read (P77 · `CS-8`; feature map §28 "Organizer
 * Money page", "Receive payouts", "Super Admin finance"; ADR-085):
 *
 * - **the payer** — what they owe or paid (`GET /me/settlements`);
 * - **the organizer** — every party's line on their event, by the name on the
 *   apportionment table, never a contact (`GET /events/:eventId/settlement`);
 *   a participant reading the same route sees their own line only;
 * - **the venue** — its payouts: gross, commission, net, retained deposit, and
 *   no payer at all (`GET /businesses/:businessId/settlements`);
 * - **finance** — everything, with per-currency totals and the transition log
 *   (`/admin/settlements`).
 *
 * Titles and names come from the owners' ports, one per settlement on a page
 * of at most fifty; a port that fails loses the label and keeps the row.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  OPEN_SETTLEMENT_CHARGE_STATUSES,
  PAID_SETTLEMENT_CHARGE_STATUSES,
  settlementActions,
  type AdminSettlement,
  type AdminSettlementCharge,
  type AdminSettlementDetail,
  type AdminSettlementList,
  type BusinessSettlement,
  type EventSettlement,
  type MySettlementCharge,
  type MySettlements,
  type SettlementPartyLine,
  type SettlementStatus,
} from '@jeiger/contracts';

import { BusinessService } from '../../business/listing/business.service.js';
import {
  COST_SHARE_SETTLEMENT,
  type CostShareSettlementPort,
  type SettlementTerms,
} from '../../costshare/settlement/cost-share-settlement.port.js';
import { LedgerService } from '../ledger/ledger.service.js';
import type { SettlementChargeRow, SettlementRow } from './settlement.entity.js';
import { chargeMoney, settlementMoney } from './settlement.service.js';
import { SettlementStore } from './settlement.store.js';

const PAGE = 50;

/** What is held for a settlement now: paid less refunded, a charged-back share excluded. */
export function collectedOf(charges: readonly SettlementChargeRow[]): number {
  return charges
    .filter(
      (charge) =>
        PAID_SETTLEMENT_CHARGE_STATUSES.includes(charge.status) || charge.status === 'refunded',
    )
    .reduce((total, charge) => {
      const money = chargeMoney(charge);
      return total + money.amount - money.refunded;
    }, 0);
}

function common(row: SettlementRow, title: string | null) {
  const money = settlementMoney(row);
  return {
    id: row.id,
    eventId: row.eventId,
    eventTitle: title,
    currency: row.currency,
    totalAmount: money.total,
    status: row.status,
    holdReason: row.holdReason,
    closeReason: row.closeReason,
    chargePolicy: row.chargePolicy,
    chargeDueAt: row.chargeDueAt.toISOString(),
    payoutDueAt: row.payoutDueAt.toISOString(),
    payoutStatus: row.payoutStatus,
    decidedByRps: row.decidedByRps,
    depositAmount: money.deposit,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class SettlementViewsService {
  constructor(
    private readonly store: SettlementStore,
    private readonly ledger: LedgerService,
    private readonly businesses: BusinessService,
    @Inject(COST_SHARE_SETTLEMENT) private readonly costShare: CostShareSettlementPort,
  ) {}

  /** `GET /me/settlements`. */
  async mine(userId: string): Promise<MySettlements> {
    const [charges, organized] = await Promise.all([
      this.store.chargesForPayer(userId, PAGE),
      this.store.forOrganizer(userId, PAGE),
    ]);
    const settlements = new Map(
      (await this.store.findMany([...new Set(charges.map((charge) => charge.settlementId))])).map(
        (row) => [row.id, row],
      ),
    );
    const titles = await this.titles([...settlements.values(), ...organized]);
    const venues = await this.venueNames([...settlements.values()]);
    const organizedCharges = await this.store.chargesOfMany(organized.map((row) => row.id));

    return {
      charges: charges.flatMap((charge): MySettlementCharge[] => {
        const settlement = settlements.get(charge.settlementId);
        if (settlement === undefined) return [];
        return [
          {
            ...chargeCommon(charge, settlement, titles.get(settlement.eventId) ?? null),
            venueName:
              settlement.venueBusinessId === null
                ? null
                : (venues.get(settlement.venueBusinessId) ?? null),
            payable: charge.status === 'action_required',
            decidedByRps: settlement.decidedByRps,
          },
        ];
      }),
      organized: organized.map((row) => {
        const own = organizedCharges.filter((charge) => charge.settlementId === row.id);
        return Object.assign(common(row, titles.get(row.eventId) ?? null), {
          collectedAmount: collectedOf(own),
          openCharges: own.filter((charge) =>
            OPEN_SETTLEMENT_CHARGE_STATUSES.includes(charge.status),
          ).length,
        });
      }),
    };
  }

  /** One charge the caller owes, for the in-app pay page — or `null` when it is not theirs. */
  async myCharge(userId: string, chargeId: string): Promise<MySettlementCharge | null> {
    const charge = await this.store.findCharge(chargeId);
    if (charge === null || charge.payerUserId !== userId) return null;
    const settlement = await this.store.findById(charge.settlementId);
    if (settlement === null) return null;
    const titles = await this.titles([settlement]);
    const venues = await this.venueNames([settlement]);
    return {
      ...chargeCommon(charge, settlement, titles.get(settlement.eventId) ?? null),
      venueName:
        settlement.venueBusinessId === null
          ? null
          : (venues.get(settlement.venueBusinessId) ?? null),
      payable: charge.status === 'action_required',
      decidedByRps: settlement.decidedByRps,
    };
  }

  /**
   * `GET /events/:eventId/settlement`: every line for the organizer, the
   * caller's own line for a payer, `null` for anybody else (the route's 404).
   */
  async forEvent(eventId: string, userId: string): Promise<EventSettlement | null> {
    const settlement = await this.store.findByEvent(eventId);
    if (settlement === null) return null;
    const charges = await this.store.chargesOf(settlement.id);
    const organizer = await this.costShare.organizes(userId, eventId).catch(() => false);
    const own = charges.filter((charge) => charge.payerUserId === userId);
    if (!organizer && own.length === 0) return null;

    const terms = await this.costShare.termsFor(eventId).catch(() => undefined);
    const venues = await this.venueNames([settlement]);
    const visible = organizer ? charges : own;
    return {
      ...common(settlement, terms?.title ?? null),
      venueBusinessId: settlement.venueBusinessId,
      venueName:
        settlement.venueBusinessId === null
          ? null
          : (venues.get(settlement.venueBusinessId) ?? null),
      collectedAmount: organizer ? collectedOf(charges) : collectedOf(own),
      lines: visible.map((charge) => lineOf(charge, terms)),
      viewerIsOrganizer: organizer,
    };
  }

  /** `GET /businesses/:businessId/settlements` — the venue's payouts. */
  async forBusiness(
    businessId: string,
    page: {
      readonly status?: SettlementStatus | undefined;
      readonly limit: number;
      readonly offset: number;
    },
  ): Promise<{ items: BusinessSettlement[]; total: number }> {
    const { items, total } = await this.store.list({ ...page, venueBusinessId: businessId });
    const titles = await this.titles(items);
    const charges = await this.store.chargesOfMany(items.map((row) => row.id));
    const payouts = await this.payoutRows(items);
    return {
      total,
      items: items.map((row) => {
        const payout =
          row.payoutTransactionId === null ? undefined : payouts.get(row.payoutTransactionId);
        return Object.assign(common(row, titles.get(row.eventId) ?? null), {
          collectedAmount: collectedOf(charges.filter((charge) => charge.settlementId === row.id)),
          payoutGross: payout?.amount ?? null,
          payoutFee: payout?.feeAmount ?? null,
          payoutAmount: payout === undefined ? null : payout.amount - payout.feeAmount,
          retainedAmount: settlementMoney(row).retained,
          paidOutAt: row.paidOutAt?.toISOString() ?? null,
        });
      }),
    };
  }

  /** `GET /admin/settlements`. */
  async forAdmin(filter: {
    readonly status?: SettlementStatus | undefined;
    readonly eventId?: string | undefined;
    readonly businessId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<AdminSettlementList> {
    const query = {
      status: filter.status,
      eventId: filter.eventId,
      venueBusinessId: filter.businessId,
    };
    const [{ items, total }, totals] = await Promise.all([
      this.store.list({ ...query, limit: filter.limit, offset: filter.offset }),
      this.store.totals(query),
    ]);
    const titles = await this.titles(items);
    const charges = await this.store.chargesOfMany(items.map((row) => row.id));
    return {
      total,
      totals: [...totals],
      items: items.map((row) =>
        toAdminSettlement(
          row,
          titles.get(row.eventId) ?? null,
          charges.filter((charge) => charge.settlementId === row.id),
        ),
      ),
    };
  }

  /** `GET /admin/settlements/:id`. */
  async adminDetail(settlementId: string): Promise<AdminSettlementDetail | null> {
    const settlement = await this.store.findById(settlementId);
    if (settlement === null) return null;
    const [charges, transitions, titles] = await Promise.all([
      this.store.chargesOf(settlementId),
      this.store.transitionsOf(settlementId),
      this.titles([settlement]),
    ]);
    const view = toAdminSettlement(settlement, titles.get(settlement.eventId) ?? null, charges);
    return {
      settlement: view,
      charges: charges.map(toAdminCharge),
      transitions: transitions.map((row) => ({
        subject: row.subject,
        subjectId: row.chargeId ?? row.settlementId,
        from: row.fromStatus,
        to: row.toStatus,
        actorType: row.actorType,
        reason: row.reason,
        at: row.at.toISOString(),
      })),
      actions: settlementActions({
        status: settlement.status,
        holdReason: settlement.holdReason,
        payoutStatus: settlement.payoutStatus,
        openDisputes: view.openDisputes,
        paidCharges: charges.filter(
          (charge) => charge.status === 'paid' || charge.status === 'partially_refunded',
        ).length,
        openCharges: charges.filter((charge) =>
          OPEN_SETTLEMENT_CHARGE_STATUSES.includes(charge.status),
        ).length,
      }),
    };
  }

  /** The admin shape of one settlement, for a controller answering an action. */
  async adminOne(settlementId: string): Promise<AdminSettlement | null> {
    return (await this.adminDetail(settlementId))?.settlement ?? null;
  }

  /*
   * ----------------------------------------------------------------- internals
   */

  private async titles(rows: readonly SettlementRow[]): Promise<Map<string, string | null>> {
    const eventIds = [...new Set(rows.map((row) => row.eventId))];
    const entries = await Promise.all(
      eventIds.map(async (eventId) => {
        const terms = await this.costShare.termsFor(eventId).catch(() => undefined);
        return [eventId, terms?.title ?? null] as const;
      }),
    );
    return new Map(entries);
  }

  private async venueNames(rows: readonly SettlementRow[]): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows.flatMap((row) => (row.venueBusinessId === null ? [] : [row.venueBusinessId])),
      ),
    ];
    const entries = await Promise.all(
      ids.map(
        async (id) =>
          [id, (await this.businesses.get(id).catch(() => null))?.name ?? null] as const,
      ),
    );
    return new Map(
      entries.filter((entry): entry is readonly [string, string] => entry[1] !== null),
    );
  }

  private async payoutRows(rows: readonly SettlementRow[]) {
    const entries = await Promise.all(
      rows.flatMap((row) =>
        row.payoutTransactionId === null
          ? []
          : [
              this.ledger
                .findById(row.payoutTransactionId)
                .then((tx) => [row.payoutTransactionId as string, tx] as const),
            ],
      ),
    );
    return new Map(entries.flatMap(([id, tx]) => (tx === null ? [] : [[id, tx] as const])));
  }
}

function chargeCommon(
  charge: SettlementChargeRow,
  settlement: SettlementRow,
  title: string | null,
) {
  const money = chargeMoney(charge);
  return {
    id: charge.id,
    settlementId: settlement.id,
    eventId: settlement.eventId,
    eventTitle: title,
    currency: settlement.currency,
    sharePct: charge.sharePct,
    amount: money.amount,
    status: charge.status,
    refundedAmount: money.refunded,
    dueAt: settlement.chargeDueAt.toISOString(),
    payBy: charge.payBy?.toISOString() ?? null,
    paidAt: charge.paidAt?.toISOString() ?? null,
  };
}

function lineOf(
  charge: SettlementChargeRow,
  terms: SettlementTerms | undefined,
): SettlementPartyLine {
  const money = chargeMoney(charge);
  const party = terms?.parties.find((row) =>
    charge.party === 'organizer'
      ? row.party === 'organizer'
      : row.participantId === charge.participantId,
  );
  return {
    chargeId: charge.id,
    party: charge.party,
    name: party?.name ?? (charge.party === 'organizer' ? 'Organizer' : 'Participant'),
    sharePct: charge.sharePct,
    amount: money.amount,
    status: charge.status,
    refundedAmount: money.refunded,
    paidAt: charge.paidAt?.toISOString() ?? null,
  };
}

export function toAdminCharge(charge: SettlementChargeRow): AdminSettlementCharge {
  const money = chargeMoney(charge);
  return {
    id: charge.id,
    party: charge.party,
    payerUserId: charge.payerUserId,
    participantId: charge.participantId,
    sharePct: charge.sharePct,
    amount: money.amount,
    feeAmount: money.fee,
    refundedAmount: money.refunded,
    status: charge.status,
    attempts: charge.attempts,
    lastFailureCode: charge.lastFailureCode,
    transactionId: charge.transactionId,
    payBy: charge.payBy?.toISOString() ?? null,
    paidAt: charge.paidAt?.toISOString() ?? null,
  };
}

function toAdminSettlement(
  row: SettlementRow,
  title: string | null,
  charges: readonly SettlementChargeRow[],
): AdminSettlement {
  return {
    ...common(row, title),
    organizerUserId: row.organizerUserId,
    venueBusinessId: row.venueBusinessId,
    payeeUserId: row.payeeUserId,
    region: row.region,
    stream: row.stream,
    collectedAmount: collectedOf(charges),
    retainedAmount: settlementMoney(row).retained,
    payoutTransactionId: row.payoutTransactionId,
    openDisputes: charges.filter((charge) => charge.status === 'disputed').length,
  };
}
