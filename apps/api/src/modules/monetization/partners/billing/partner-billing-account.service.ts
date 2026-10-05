/**
 * Who pays a business's Certified Partner Program statements, and the
 * statements themselves (TASK-106b · `MON-3`; ADR-163 §3).
 *
 * The certification belongs to a business; the card is a person's. `PUT
 * …/partner-billing` makes the calling member — who must hold
 * `permission.billing.manage` at the business, which the route asks and this
 * service asks again (the API and ads modules' `setBillingMember`) — the
 * **billing member** whose default saved card every later statement is charged
 * to. One member per business, whichever programs it belongs to.
 *
 * Choosing a member is not required to apply: an unpriced program never owes
 * anything. A statement charged while nobody pays fails as `no_billing_member`
 * and the certification goes `past_due`.
 */

import { Inject, Injectable } from '@nestjs/common';
import type {
  PartnerBillingAccount,
  PartnerStatement,
  PartnerStatementStatus,
} from '@jeiger/contracts';

import {
  PARTNER_BILLING,
  type PartnerBillingPort,
} from '../../../commerce/partner-billing/partner-billing.port.js';
import { RbacService } from '../../../config/rbac/rbac.service.js';
import { PartnerRejectedError } from '../partners.types.js';
import {
  PartnerBillingStore,
  type StatementLineRow,
  type StatementRow,
} from './partner-billing.store.js';

export const BILLING_PERMISSION = 'permission.billing.manage' as const;

@Injectable()
export class PartnerBillingAccountService {
  constructor(
    private readonly store: PartnerBillingStore,
    private readonly rbac: RbacService,
    @Inject(PARTNER_BILLING) private readonly billing: PartnerBillingPort,
  ) {}

  async view(businessId: string): Promise<PartnerBillingAccount> {
    const [billingUserId, pastDue] = await Promise.all([
      this.store.billingUserOf(businessId),
      this.store.pastDueCertificationsOf(businessId),
    ]);
    return {
      businessId,
      billingUserId,
      hasPaymentMethod:
        billingUserId === null ? false : await this.billing.hasSavedMethod(billingUserId),
      pastDueCertificationIds: pastDue,
    };
  }

  /** Make the caller the billing member. */
  async setBillingMember(businessId: string, userId: string): Promise<PartnerBillingAccount> {
    if (!(await this.rbac.can(userId, BILLING_PERMISSION, businessId))) {
      throw new PartnerRejectedError(
        'billing_member_not_allowed',
        'Only a member who manages billing for the business can pay its partner statements.',
      );
    }
    await this.store.upsertAccount(businessId, userId);
    return this.view(businessId);
  }

  async statementsOf(
    businessId: string,
    page: { readonly after: string | null; readonly limit: number },
  ): Promise<{ items: PartnerStatement[]; nextAfter: string | null }> {
    return this.page({ businessId, status: null, ...page });
  }

  async statementOf(businessId: string, statementId: string): Promise<PartnerStatement> {
    const row = await this.store.statement(statementId);
    if (row?.businessId !== businessId) {
      throw new PartnerRejectedError('not_found', 'There is no such statement.');
    }
    return present(row, await this.store.linesOf([row.id]));
  }

  /** Any business's statement — the consoles' read. */
  async get(statementId: string): Promise<PartnerStatement> {
    const row = await this.store.statement(statementId);
    if (row === null) throw new PartnerRejectedError('not_found', 'There is no such statement.');
    return present(row, await this.store.linesOf([row.id]));
  }

  /** The finance and program consoles' list (TASK-106f draws it). */
  async list(filter: {
    readonly businessId: string | null;
    readonly status: PartnerStatementStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: PartnerStatement[]; nextAfter: string | null }> {
    return this.page(filter);
  }

  private async page(filter: {
    readonly businessId: string | null;
    readonly status: PartnerStatementStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: PartnerStatement[]; nextAfter: string | null }> {
    const rows = await this.store.statements({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    const lines = await this.store.linesOf(page.map((row) => row.id));
    return {
      items: page.map((row) => present(row, lines)),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}

export function present(row: StatementRow, lines: readonly StatementLineRow[]): PartnerStatement {
  return {
    id: row.id,
    certificationId: row.certificationId,
    programId: row.programId,
    businessId: row.businessId,
    month: row.month,
    currency: row.currency,
    membershipMinor: row.membershipMinor,
    commissionMinor: row.commissionMinor,
    creditBroughtMinor: row.creditBroughtMinor,
    amountMinor: row.amountMinor,
    creditCarriedMinor: row.creditCarriedMinor,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    lines: lines
      .filter((line) => line.statementId === row.id)
      .map((line) => ({
        jobId: line.jobId,
        kind: line.kind,
        cause: line.cause,
        amountMinor: line.amountMinor,
        createdAt: line.createdAt.toISOString(),
      })),
  };
}
