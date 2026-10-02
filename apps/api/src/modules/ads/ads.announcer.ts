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

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { BusinessService } from '../business/listing/business.service.js';
import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from '../business/organizations/organization-locations.port.js';
import { ConfigStore } from '../config/config-store.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import { campaignOwnerOf } from './ads.views.js';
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
    // P101c · an organization's name, for its billing member's notice.
    @Optional()
    @Inject(ORGANIZATION_LOCATIONS)
    private readonly organizations?: OrganizationLocationsPort,
  ) {}

  /**
   * P87a widened the payload twice, and the second one is load-bearing.
   *
   * `owner` replaced `businessId` because an Event Boost may be an organizer's.
   * And the **promoted subject** now rides along because `SRCH-4`'s `featured`
   * term means "somebody paid for this to rank higher": the search indexer
   * re-reads the event when a boost goes live and again when its window
   * closes, and it cannot ask which event a campaign promotes without reading
   * `ad_campaigns`, which is the module rule. Still ids only, never a bid.
   */
  async changed(
    campaign: Pick<
      AdCampaignRow,
      | 'id'
      | 'businessId'
      | 'organizerUserId'
      | 'organizationId'
      | 'kind'
      | 'subjectType'
      | 'subjectId'
    >,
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
          owner: campaignOwnerOf(campaign),
          kind: campaign.kind,
          subjectType: campaign.subjectType,
          subjectId: campaign.subjectId,
          change,
        },
      }),
    );
  }

  /**
   * P87a: an organizer's boost has no business name and no dashboard, so the
   * copy names the campaign and the link goes to the buyer's own page. The
   * template's `businessName` becomes an empty string, which its copy already
   * tolerates for the same reason every other optional variable does.
   */
  async reviewed(campaign: AdCampaignRow, approved: boolean, note: string | null): Promise<void> {
    const recipient = campaign.createdBy;
    if (recipient === null) return;
    await this.safely(`business.ad_reviewed for ${campaign.id}`, async () => {
      const [businessName, baseUrl] = await Promise.all([
        campaign.businessId !== null
          ? this.nameOf(campaign.businessId)
          : campaign.organizationId !== null
            ? this.organizationNameOf(campaign.organizationId)
            : '',
        this.config.get('notification.web_base_url'),
      ]);
      // P101c · an organization's campaign is read on its central dashboard (TASK-101i).
      const campaignPath =
        campaign.businessId !== null
          ? `/businesses/${campaign.businessId}/ads/campaigns/${campaign.id}`
          : campaign.organizationId !== null
            ? `/organizations/${campaign.organizationId}/ads/campaigns/${campaign.id}`
            : `/me/boosts/${campaign.id}`;
      await this.notifications.trigger({
        templateKey: 'business.ad_reviewed',
        recipients: [{ userId: recipient }],
        variables: {
          businessName,
          campaignName: campaign.name,
          approved,
          note: note ?? '',
          campaignUrl: `${baseUrl}${campaignPath}`,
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
        invoice.organizationId === null
          ? this.nameOf(invoice.businessId ?? '')
          : this.organizationNameOf(invoice.organizationId),
        this.config.get('notification.web_base_url'),
      ]);
      // P101c · an organization's invoice is paid from its central dashboard.
      const billingPath =
        invoice.organizationId === null
          ? `/businesses/${invoice.businessId ?? ''}/ads/billing`
          : `/organizations/${invoice.organizationId}/ads/billing`;
      await this.notifications.trigger({
        templateKey: 'business.ad_payment_failed',
        recipients: [{ userId: recipient }],
        variables: {
          businessName,
          amount: formatMinor(Number(invoice.amountMinor), invoice.currency),
          billingUrl: `${baseUrl}${billingPath}`,
        },
        idempotencyKey: `ad-payment-failed:${invoice.id}:${invoice.attempts}`,
      });
    });
  }

  private async nameOf(businessId: string): Promise<string> {
    const business = await this.businesses.get(businessId).catch(() => undefined);
    return business?.name ?? 'Your business';
  }

  private async organizationNameOf(organizationId: string): Promise<string> {
    const organization = await this.organizations?.organizationOf(organizationId).catch(() => null);
    return organization?.name ?? 'Your organization';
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
