/**
 * An advertiser's billing standing (P79; ADR-087 §4, PRD §12 q501).
 *
 * The advertiser is a business; the card is a person's. `PUT …/ads/advertiser`
 * makes the calling member — who must hold `permission.billing.manage` at the
 * business, which the route asks — the **billing member** whose default saved
 * card the daily invoice charges. `past_due` is set when an invoice cannot be
 * charged and cleared when the last unpaid one is paid; while it holds, the
 * auction serves none of the business's campaigns.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { AdInvoice } from '@jeiger/contracts';

import { AD_BILLING, type AdBillingPort } from '../../commerce/ad-billing/ad-billing.port.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import type { AdvertiserRow } from '../entities/ads.entities.js';
import { toInvoice } from '../ads.views.js';

@Injectable()
export class AdvertiserService {
  constructor(
    private readonly store: AdsStore,
    private readonly rbac: RbacService,
    @Inject(AD_BILLING) private readonly billing: AdBillingPort,
  ) {}

  /** The advertiser as the dashboard shows it; a business that never advertised reads as a fresh one. */
  async view(
    businessId: string,
  ): Promise<{ readonly row: AdvertiserRow; readonly hasPaymentMethod: boolean }> {
    const now = new Date();
    const row: AdvertiserRow = (await this.store.findAdvertiser(businessId)) ?? {
      businessId,
      billingUserId: null,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    const hasPaymentMethod =
      row.billingUserId === null ? false : await this.billing.hasSavedMethod(row.billingUserId);
    return { row, hasPaymentMethod };
  }

  /** Make the caller the billing member. */
  async setBillingMember(businessId: string, userId: string): Promise<AdvertiserRow> {
    if (!(await this.rbac.can(userId, 'permission.billing.manage', businessId))) {
      throw new AdsRejectedError(
        'billing_member_not_allowed',
        'Only a member who manages billing for the business can pay for its advertising.',
      );
    }
    return this.store.transaction((manager) =>
      this.store.upsertAdvertiser(manager, businessId, userId),
    );
  }

  /**
   * What a postpaid campaign needs before it may run up a bill: a billing
   * member who still manages billing, with a saved card, and no unpaid invoice.
   *
   * @throws AdsRejectedError `no_billing` (402)
   */
  async assertBillable(businessId: string): Promise<void> {
    const advertiser = await this.store.findAdvertiser(businessId);
    const member = advertiser?.billingUserId ?? null;
    if (member === null) {
      throw new AdsRejectedError(
        'no_billing',
        'Choose who pays for this business’s advertising first.',
      );
    }
    if (advertiser?.status === 'past_due') {
      throw new AdsRejectedError(
        'no_billing',
        'An advertising invoice is unpaid. Pay it to run campaigns.',
      );
    }
    const [allowed, hasCard] = await Promise.all([
      this.rbac.can(member, 'permission.billing.manage', businessId),
      this.billing.hasSavedMethod(member),
    ]);
    if (!allowed) {
      throw new AdsRejectedError(
        'no_billing',
        'The member who paid for advertising no longer manages billing; choose another.',
      );
    }
    if (!hasCard) {
      throw new AdsRejectedError('no_billing', 'The billing member has no saved card.');
    }
  }

  async invoices(businessId: string): Promise<AdInvoice[]> {
    return (await this.store.invoicesOf(businessId)).map(toInvoice);
  }
}
