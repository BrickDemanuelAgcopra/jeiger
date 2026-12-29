/**
 * A merchant's voucher offers and the platform's review of them (TASK-338 ·
 * `PAY-4`, PRD §12 q1517).
 *
 * **Nothing here moves money.** An offer is words and terms; it can be bought
 * only after an administrator approves it, and what was approved is what is
 * sold — an approved offer cannot be rewritten, only paused or ended, and a
 * change means a new offer through review again.
 *
 * The feature is closed until `voucher.rules` is set: writing and submitting
 * answer `not_open`. Reading, pausing and ending are never refused for that,
 * so a switch turned off cannot strand an offer on sale.
 */

import { Injectable } from '@nestjs/common';
import {
  canTransitionVoucherOffer,
  voucherOfferEditable,
  voucherOfferProblems,
  type FieldError,
  type VoucherOffer,
  type VoucherOfferActor,
  type VoucherOfferList,
  type VoucherOfferStatus,
  type VoucherOfferWrite,
  type VoucherRules,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { VoucherOfferStore, type VoucherOfferRow } from './voucher-offer.store.js';

export class VoucherRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'not_open' | 'invalid' | 'invalid_transition' | 'locked',
    message: string,
    readonly fieldErrors: readonly FieldError[] = [],
  ) {
    super(message);
    this.name = 'VoucherRejectedError';
  }
}

/** How many offers the review queue lists at once. */
const QUEUE_LIMIT = 200;

@Injectable()
export class VoucherOfferService {
  constructor(
    private readonly store: VoucherOfferStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------- reads */

  async listFor(businessId: string): Promise<VoucherOfferList> {
    const [rules, rows] = await Promise.all([this.rules(), this.store.listForBusiness(businessId)]);
    return { rules, items: rows.map((row) => toOffer(row)) };
  }

  async queue(status: VoucherOfferStatus): Promise<VoucherOffer[]> {
    return (await this.store.listByStatus(status, QUEUE_LIMIT)).map((row) => toOffer(row));
  }

  /* --------------------------------------------------------------- writes */

  async create(
    businessId: string,
    write: VoucherOfferWrite,
    actorId: string,
    now = new Date(),
  ): Promise<VoucherOffer> {
    this.assertTerms(write, await this.openRules(), now);
    return toOffer(await this.store.insert(businessId, write, actorId));
  }

  async rewrite(
    businessId: string,
    offerId: string,
    write: VoucherOfferWrite,
    now = new Date(),
  ): Promise<VoucherOffer> {
    this.assertTerms(write, await this.openRules(), now);
    await this.store.transaction(async (manager) => {
      const row = await this.owned(await this.store.findForUpdate(manager, offerId), businessId);
      if (!voucherOfferEditable(row.status)) {
        throw new VoucherRejectedError(
          'locked',
          'An offer that was submitted is sold as reviewed. End it and write a new one to change it.',
        );
      }
      await this.store.rewrite(manager, offerId, write);
    });
    return this.read(offerId);
  }

  /** The merchant moves an offer: submit, withdraw, pause, resume, end. */
  async move(
    businessId: string,
    offerId: string,
    to: VoucherOfferStatus,
    now = new Date(),
  ): Promise<VoucherOffer> {
    // Only what begins a sale asks the switch and the limits again.
    const rules = to === 'in_review' || to === 'approved' ? await this.openRules() : null;
    await this.store.transaction(async (manager) => {
      const row = await this.owned(await this.store.findForUpdate(manager, offerId), businessId);
      this.assertMove(row.status, to, 'merchant');
      if (rules !== null && to === 'in_review') this.assertTerms(termsOf(row), rules, now);
      await this.store.setStatus(manager, offerId, to);
    });
    return this.read(offerId);
  }

  /** The platform's decision on an offer in review. Audited in the same transaction. */
  async decide(
    offerId: string,
    decision: { readonly approve: boolean; readonly note?: string | undefined },
    adminId: string,
  ): Promise<VoucherOffer> {
    const to: VoucherOfferStatus = decision.approve ? 'approved' : 'rejected';
    const note = (decision.note ?? '').trim();
    await this.store.transaction(async (manager) => {
      const row = await this.store.findForUpdate(manager, offerId);
      if (row === null) throw new VoucherRejectedError('not_found', 'There is no such offer.');
      this.assertMove(row.status, to, 'admin');
      await this.store.setStatus(manager, offerId, to, {
        note: note.length === 0 ? null : note,
        reviewerId: adminId,
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: decision.approve ? 'voucher.offer.approve' : 'voucher.offer.reject',
          entityType: 'voucher_offer',
          entityId: offerId,
          before: { status: row.status },
          after: { status: to, ...(note.length === 0 ? {} : { note }) },
        },
        manager,
      );
    });
    return this.read(offerId);
  }

  /** An administrator takes an offer off sale. Audited. */
  async adminMove(
    offerId: string,
    to: Extract<VoucherOfferStatus, 'paused' | 'ended'>,
    adminId: string,
  ): Promise<VoucherOffer> {
    await this.store.transaction(async (manager) => {
      const row = await this.store.findForUpdate(manager, offerId);
      if (row === null) throw new VoucherRejectedError('not_found', 'There is no such offer.');
      this.assertMove(row.status, to, 'admin');
      await this.store.setStatus(manager, offerId, to);
      await this.audit.record(
        {
          actorId: adminId,
          action: `voucher.offer.${to === 'paused' ? 'pause' : 'end'}`,
          entityType: 'voucher_offer',
          entityId: offerId,
          before: { status: row.status },
          after: { status: to },
        },
        manager,
      );
    });
    return this.read(offerId);
  }

  /* ---------------------------------------------------------------- facts */

  /** The limits, or `null` while vouchers are closed. */
  async rules(): Promise<VoucherRules | null> {
    try {
      return await this.config.get('voucher.rules');
    } catch {
      return null;
    }
  }

  private async openRules(): Promise<VoucherRules> {
    const rules = await this.rules();
    if (rules === null) {
      throw new VoucherRejectedError('not_open', 'Vouchers are not available yet.');
    }
    return rules;
  }

  private assertTerms(write: VoucherOfferWrite, rules: VoucherRules, now: Date): void {
    const problems = voucherOfferProblems(write, rules, now);
    if (problems.length > 0) {
      throw new VoucherRejectedError('invalid', 'That offer cannot be saved as written.', problems);
    }
  }

  private assertMove(
    from: VoucherOfferStatus,
    to: VoucherOfferStatus,
    actor: VoucherOfferActor,
  ): void {
    if (!canTransitionVoucherOffer(from, to, actor)) {
      throw new VoucherRejectedError(
        'invalid_transition',
        `An offer that is ${from.replace('_', ' ')} cannot be moved to ${to.replace('_', ' ')}.`,
      );
    }
  }

  /** Another business's offer is the same 404 as none. */
  private async owned(row: VoucherOfferRow | null, businessId: string): Promise<VoucherOfferRow> {
    if (row === null || row.businessId !== businessId) {
      throw new VoucherRejectedError('not_found', 'There is no such offer.');
    }
    return row;
  }

  private async read(offerId: string): Promise<VoucherOffer> {
    const row = await this.store.find(offerId);
    if (row === null) throw new VoucherRejectedError('not_found', 'There is no such offer.');
    return toOffer(row);
  }
}

function termsOf(row: VoucherOfferRow): VoucherOfferWrite {
  return {
    kind: row.kind,
    title: row.title,
    finePrint: row.finePrint,
    paidMinor: Number(row.paidMinor),
    faceMinor: Number(row.faceMinor),
    currency: row.currency,
    promoEndsAt: row.promoEndsAt === null ? null : new Date(row.promoEndsAt).toISOString(),
    quantityCap: row.quantityCap,
  };
}

export function toOffer(row: VoucherOfferRow): VoucherOffer {
  return {
    id: row.id,
    businessId: row.businessId,
    ...termsOf(row),
    soldCount: row.soldCount,
    status: row.status,
    reviewNote: row.reviewNote,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
