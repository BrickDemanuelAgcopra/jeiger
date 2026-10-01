/**
 * Who pays for a business's API use (P91b · `MON-3`; ADR-119 §2; PRD §12 q760)
 * — and, since P100h, a Pro Network's (q922; ADR-138).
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
 *
 * A network has no billing permission of its own: its billing member is a
 * person holding `permission.network.manage` **at the network** (a Network
 * Admin), the permission every network write asks. Its founder's plan sells
 * the access; whoever of its admins chooses to pay, pays.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { ApiBillingAccount, ApiInvoice } from '@jeiger/contracts';

import {
  API_BILLING,
  type ApiBillingPort,
} from '../../../commerce/api-billing/api-billing.port.js';
import { RbacService } from '../../../config/rbac/rbac.service.js';
import { NETWORK_DEVELOPER_PERMISSION } from '../public-api.constants.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import { ownerIds } from '../public-api.owner.js';
import type { ApiOwner } from '../public-api.types.js';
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

  async view(owner: ApiOwner): Promise<ApiBillingAccount> {
    const [account, pastDue] = await Promise.all([
      this.store.findAccount(owner),
      this.store.pastDueApplicationsOf(owner),
    ]);
    const billingUserId = account?.billingUserId ?? null;
    return {
      ownerType: owner.type,
      ...ownerIds(owner),
      billingUserId,
      hasPaymentMethod:
        billingUserId === null ? false : await this.billing.hasSavedMethod(billingUserId),
      pastDueApplicationIds: pastDue,
    };
  }

  /** Make the caller the billing member. */
  async setBillingMember(owner: ApiOwner, userId: string): Promise<ApiBillingAccount> {
    const permission =
      owner.type === 'business' ? BILLING_PERMISSION : NETWORK_DEVELOPER_PERMISSION;
    if (!(await this.rbac.can(userId, permission, owner.id))) {
      throw new PublicApiRejectedError(
        'billing_member_not_allowed',
        owner.type === 'business'
          ? 'Only a member who manages billing for the business can pay for its API use.'
          : 'Only an administrator of the network can pay for its API use.',
      );
    }
    await this.store.upsertAccount(owner, userId);
    return this.view(owner);
  }

  async invoices(owner: ApiOwner): Promise<ApiInvoice[]> {
    return (await this.store.invoicesOf(owner, INVOICE_LIST_LIMIT)).map(toApiInvoice);
  }
}
