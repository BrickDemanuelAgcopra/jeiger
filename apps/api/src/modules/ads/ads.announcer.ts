/**
 * What the ads module tells the rest of JEIGER, and the two people it tells
 * anything (P79). Best-effort, like every announcer here: a notice that cannot
 * be sent is logged and never fails the decision that caused it.
 *
 * - `ad_campaign.updated` — ids, the kind and the change; never a bid;
 * - `business.ad_reviewed` — to the member who submitted a campaign or bought
 *   a promotion;
 * - `business.ad_payment_failed` — to the billing member, when a day of spend
 *   could not be charged and the campaigns stopped.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { BusinessService } from '../business/listing/business.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import type { AdCampaignRow, AdInvoiceRow } from './entities/ads.entities.js';

export type AdCampaignChange =
  | 'created'
  | 'updated'
  | 'submitted'
  | 'approved'
  | 'rejected'
  | 'paused'
  | 'resumed'
  | 'suspended'
  | 'reinstated'
  | 'completed'
  | 'cancelled'
  | 'paid';

@Injectable()
export class AdsAnnouncer {
  private readonly logger = new Logger(AdsAnnouncer.name);

  constructor(
    private readonly events: EventBusPublisher,
    private readonly notifications: NotificationsService,
    private readonly businesses: BusinessService,
    private readonly config: ConfigStore,
  ) {}

  async changed(
    campaign: Pick<AdCampaignRow, 'id' | 'businessId' | 'kind'>,
    change: AdCampaignChange,
    actor: { readonly type: 'user' | 'admin' | 'system'; readonly id: string | null },
  ): Promise<void> {
    await this.safely(`ad_campaign.updated(${change}) for ${campaign.id}`, () =>
      this.events.publish({
        name: 'ad_campaign.updated',
        actor: actor.id === null ? { type: actor.type } : { type: actor.type, id: actor.id },
        subject: { type: 'ad_campaign', id: campaign.id },
        payload: {
          campaignId: campaign.id,
          businessId: campaign.businessId,
          kind: campaign.kind,
          change,
        },
      }),
    );
  }

  async reviewed(campaign: AdCampaignRow, approved: boolean, note: string | null): Promise<void> {
    const recipient = campaign.createdBy;
    if (recipient === null) return;
    await this.safely(`business.ad_reviewed for ${campaign.id}`, async () => {
      const [businessName, baseUrl] = await Promise.all([
        this.nameOf(campaign.businessId),
        this.config.get('notification.web_base_url'),
      ]);
      await this.notifications.trigger({
        templateKey: 'business.ad_reviewed',
        recipients: [{ userId: recipient }],
        variables: {
          businessName,
          campaignName: campaign.name,
          approved,
          note: note ?? '',
          campaignUrl: `${baseUrl}/businesses/${campaign.businessId}/ads/campaigns/${campaign.id}`,
        },
        idempotencyKey: `ad-reviewed:${campaign.id}:${approved ? 'approved' : 'rejected'}:${campaign.updatedAt.getTime()}`,
      });
    });
  }

  async paymentFailed(invoice: AdInvoiceRow): Promise<void> {
    const recipient = invoice.billingUserId;
    if (recipient === null) return;
    await this.safely(`business.ad_payment_failed for ${invoice.id}`, async () => {
      const [businessName, baseUrl] = await Promise.all([
        this.nameOf(invoice.businessId),
        this.config.get('notification.web_base_url'),
      ]);
      await this.notifications.trigger({
        templateKey: 'business.ad_payment_failed',
        recipients: [{ userId: recipient }],
        variables: {
          businessName,
          amount: formatMinor(Number(invoice.amountMinor), invoice.currency),
          billingUrl: `${baseUrl}/businesses/${invoice.businessId}/ads/billing`,
        },
        idempotencyKey: `ad-payment-failed:${invoice.id}:${invoice.attempts}`,
      });
    });
  }

  private async nameOf(businessId: string): Promise<string> {
    const business = await this.businesses.get(businessId).catch(() => undefined);
    return business?.name ?? 'Your business';
  }

  private async safely(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `could not announce ${what}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}

/**
 * Minor units as display text — `1250 EUR` → `€12.50` — with integer
 * arithmetic handed to `Intl` as a string, so no amount passes through a
 * float. A sibling of the invitation copy's formatter (the P56 allowance for an
 * eight-line formatter), kept here so the ads module imports nothing of cost
 * share's.
 */
export function formatMinor(minor: number, currency: string): string {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const whole = BigInt(Math.abs(Math.trunc(minor)));
  const scale = 10n ** BigInt(digits);
  const decimal =
    digits === 0
      ? `${whole}`
      : `${whole / scale}.${(whole % scale).toString().padStart(digits, '0')}`;
  return format.format(`${minor < 0 ? '-' : ''}${decimal}` as Intl.StringNumericLiteral);
}
