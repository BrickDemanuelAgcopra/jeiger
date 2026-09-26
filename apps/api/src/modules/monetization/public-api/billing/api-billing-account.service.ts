/**
 * Who pays for a business's API use (P91b · `MON-3`; ADR-119 §2; PRD §12 q760).
 *
 * The application belongs to a business; the card is a person's. `PUT
 * …/developer/billing` makes the calling member — who must hold
 * `permission.billing.manage` at the business, which the route asks and this
 * service asks again (the ads module's `setBillingMember`) — the **billing
 * member** whose default saved card every later invoice is charged to. One
 * member per business, whichever of its applications an invoice is for.
 *
 * Choosing a member is not required to create an application: a free tier used
 * within its allowance never owes anything. An invoice raised while nobody pays
 * fails as `no_billing_member` and the application goes `past_due`, which the
 * portal shows beside the invoice.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { ApiBillingAccount, ApiInvoice } from '@jeiger/contracts';

import {
  API_BILLING,
  type ApiBillingPort,
} from '../../../commerce/api-billing/api-billing.port.js';
import { RbacService } from '../../../config/rbac/rbac.service.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import { toApiInvoice } from '../public-api.views.js';
import { ApiBillingStore } from './api-billing.store.js';

export const BILLING_PERMISSION = 'permission.billing.manage' as const;

/** The most invoices one read answers — two years of monthly invoices for five applications. */
export const INVOICE_LIST_LIMIT = 120;

@Injectable()
export class ApiBillingAccountService {
  constructor(
    private readonly store: ApiBillingStore,
    private readonly rbac: RbacService,
    @Inject(API_BILLING) private readonly billing: ApiBillingPort,
  ) {}

  async view(businessId: string): Promise<ApiBillingAccount> {
    const [account, pastDue] = await Promise.all([
      this.store.findAccount(businessId),
      this.store.pastDueApplicationsOf(businessId),
    ]);
    const billingUserId = account?.billingUserId ?? null;
    return {
      businessId,
      billingUserId,
      hasPaymentMethod:
        billingUserId === null ? false : await this.billing.hasSavedMethod(billingUserId),
      pastDueApplicationIds: pastDue,
    };
  }

  /** Make the caller the billing member. */
  async setBillingMember(businessId: string, userId: string): Promise<ApiBillingAccount> {
    if (!(await this.rbac.can(userId, BILLING_PERMISSION, businessId))) {
      throw new PublicApiRejectedError(
        'billing_member_not_allowed',
        'Only a member who manages billing for the business can pay for its API use.',
      );
    }
    await this.store.upsertAccount(businessId, userId);
    return this.view(businessId);
  }

  async invoices(businessId: string): Promise<ApiInvoice[]> {
    return (await this.store.invoicesOf(businessId, INVOICE_LIST_LIMIT)).map(toApiInvoice);
  }
}
