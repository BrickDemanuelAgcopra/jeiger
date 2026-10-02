/**
 * Call tracking (P101d · `ADS-3`; feature map §26 row 4 "call tracking", Super
 * Admin "tracking numbers"; ADR-144).
 *
 * A **tracking number** is bought for one `enterprise` campaign at one of the
 * locations it can be drawn as, through P99a's `TelephonyRegistry` — the
 * receptionist's adapters, so a second vendor is still one file. A unit of
 * that campaign drawn at that location shows the number instead of the
 * listing's own (`trackingPhone`), and a call to it is:
 *
 * 1. **forwarded** to the phone the listing shows the public, ringing for
 *    `ads.offline_attribution.dialTimeoutSeconds`;
 * 2. **counted** once against the campaign that bought the number — one
 *    `ad_tracked_calls` row per provider call reference, so a redelivered
 *    webhook counts nothing twice — on the campaign's own local day.
 *
 * The caller's number is read by the adapter and never kept (q986). A number
 * whose location has left the organization, or no longer shows a phone,
 * rejects the call rather than ringing somebody it no longer belongs to.
 *
 * Buying is the act that begins something, so it asks `ads_offline_attribution`
 * (and the route `enterprise.ads`); releasing and forwarding never do — a
 * switch turned off must not strand a number people already dial. A number is
 * released by the organization, or by the daily sweep once its campaign has
 * ended (`releaseEnded`). Releasing is local first (q1011): the row is marked
 * and stops forwarding before the provider is asked, so a provider that
 * refuses cannot keep a number ringing that the organization gave back; the
 * sweep asks it again until it accepts.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { campaignDayOf, contractLineCovers } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from '../../business/organizations/organization-locations.port.js';
import {
  TelephonyRegistry,
  TelephonyUnavailableError,
  type RenderedResponse,
  type TelephonyAdapter,
  type TelephonyEvent,
} from '../../ai/receptionist/telephony/telephony.port.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import { AdSubjectsService } from '../campaigns/ad-subjects.service.js';
import { EnterpriseAdsStore } from '../enterprise/enterprise-ads.store.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';
import { AttributionStore, type TrackingNumberRow } from './attribution.store.js';

/** Statuses after which a campaign shows nothing again. */
const ENDED_STATUSES = new Set(['completed', 'cancelled', 'rejected']);

const SILENT = { callId: null, voiceFor: () => undefined } as const;

@Injectable()
export class CallTrackingService {
  private readonly logger = new Logger(CallTrackingService.name);

  constructor(
    private readonly store: AttributionStore,
    private readonly ads: AdsStore,
    private readonly enterprise: EnterpriseAdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly telephony: TelephonyRegistry,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(ORGANIZATION_LOCATIONS) private readonly organizations: OrganizationLocationsPort,
  ) {}

  /* --------------------------------------------------------------- numbers */

  async listForCampaign(campaign: AdCampaignRow): Promise<TrackingNumberRow[]> {
    return this.store.numbersOf({ campaignId: campaign.id });
  }

  /** Buy a number for the campaign at one of its locations. */
  async provision(campaign: AdCampaignRow, businessId: string): Promise<TrackingNumberRow> {
    if (!(await this.flags.isOn('ads_offline_attribution'))) {
      throw new AdsRejectedError('attribution_unavailable', 'Call tracking is not available.');
    }
    const organizationId = campaign.organizationId;
    if (organizationId === null || campaign.kind !== 'enterprise') {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    if (ENDED_STATUSES.has(campaign.status)) {
      throw new AdsRejectedError('invalid_transition', 'The campaign has ended.');
    }
    const phone = await this.locationPhone(campaign, organizationId, businessId);
    if (phone === null) {
      throw new AdsRejectedError(
        'no_location_phone',
        'The location shows no phone to forward calls to.',
      );
    }
    if ((await this.store.liveNumberOf(campaign.id, businessId)) !== null) {
      throw new AdsRejectedError(
        'tracking_number_exists',
        'The campaign already has a number there.',
      );
    }

    const adapter = await this.adapter();
    const place = await this.subjects.placeOf(businessId);
    if (place.region === null) {
      throw new AdsRejectedError('unconfigured', 'The location has no country to buy a number in.');
    }
    const bought = await this.buy(adapter, place.region);
    const row = await this.store.insertNumber({
      organizationId,
      campaignId: campaign.id,
      businessId,
      number: bought.number,
      provider: adapter.name,
      providerRef: bought.providerRef,
    });
    if (row === null) {
      // Two purchases raced for one location: give the second number back.
      await this.releaseQuietly(adapter, bought.providerRef);
      throw new AdsRejectedError(
        'tracking_number_exists',
        'The campaign already has a number there.',
      );
    }
    return row;
  }

  /** The organization gives a number back. Never gated: stopping is always allowed. */
  async release(organizationId: string, numberId: string): Promise<TrackingNumberRow> {
    const number = await this.store.findNumber(numberId);
    if (number?.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such number.');
    }
    if (number.releasedAt !== null) return number;
    await this.giveBack(number);
    return (await this.store.findNumber(numberId)) ?? number;
  }

  /**
   * The daily sweep: numbers whose campaign has ended, after asking the
   * provider again for those it refused (q1011). Returns how many were released.
   */
  async releaseEnded(limit = 100): Promise<number> {
    const each = async (number: TrackingNumberRow, work: () => Promise<unknown>) => {
      try {
        return await work();
      } catch (error) {
        this.logger.warn(
          `could not release tracking number ${number.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return false;
      }
    };
    for (const number of await this.store.numbersAwaitingProvider(limit)) {
      // oxlint-disable-next-line no-await-in-loop -- one provider call per number, a handful a day.
      await each(number, () => this.returnToProvider(number));
    }
    let released = 0;
    for (const number of await this.store.numbersOfEndedCampaigns(limit)) {
      // oxlint-disable-next-line no-await-in-loop -- one provider call per number, a handful a day.
      if ((await each(number, () => this.giveBack(number))) === true) released += 1;
    }
    return released;
  }

  /* ----------------------------------------------------------------- calls */

  /** One verified webhook from a tracking number, answered in the provider's markup. */
  async handle(
    adapter: TelephonyAdapter,
    event: TelephonyEvent,
    now = new Date(),
  ): Promise<RenderedResponse> {
    if (event.type === 'incoming') return this.incoming(adapter, event, now);
    if (event.type === 'status' && event.ended && event.durationSeconds !== null) {
      await this.store.setCallDuration(adapter.name, event.callRef, event.durationSeconds);
    }
    return adapter.render([], SILENT);
  }

  private async incoming(
    adapter: TelephonyAdapter,
    event: Extract<TelephonyEvent, { type: 'incoming' }>,
    now: Date,
  ): Promise<RenderedResponse> {
    const reject = adapter.render([{ type: 'reject' }], SILENT);
    const number = await this.store.liveNumberByE164(event.to);
    if (number?.provider !== adapter.name) return reject;
    const [campaign, locations] = await Promise.all([
      this.ads.findCampaign(number.campaignId),
      this.organizations.activeLocationsOf(number.organizationId),
    ]);
    const phone =
      locations.find((location) => location.businessId === number.businessId)?.phone ?? null;
    if (campaign === null || phone === null) return reject;

    await this.store.insertCall({
      trackingNumberId: number.id,
      campaignId: number.campaignId,
      organizationId: number.organizationId,
      businessId: number.businessId,
      provider: adapter.name,
      callRef: event.callRef,
      campaignDay: campaignDayOf(now, campaign.timezone).day,
      startedAt: now,
    });
    const rules = await this.config.get('ads.offline_attribution');
    return adapter.render(
      [{ type: 'dial', number: phone, timeoutSeconds: rules.dialTimeoutSeconds }],
      SILENT,
    );
  }

  /* --------------------------------------------------------------- private */

  /**
   * The phone of a location this campaign can be drawn as, or `null` when it
   * shows none; a location it cannot be drawn as is `location_not_covered`.
   */
  private async locationPhone(
    campaign: AdCampaignRow,
    organizationId: string,
    businessId: string,
  ): Promise<string | null> {
    const notCovered = new AdsRejectedError(
      'location_not_covered',
      'The campaign is not shown at that location.',
    );
    const locations = await this.organizations.activeLocationsOf(organizationId);
    const location = locations.find((candidate) => candidate.businessId === businessId);
    if (location === undefined) throw notCovered;
    if (campaign.subjectType === 'organization') {
      const line =
        campaign.contractLineId === null
          ? null
          : await this.enterprise.findLine(campaign.contractLineId);
      if (line === null || !contractLineCovers(line, businessId)) throw notCovered;
    } else {
      const listing = await this.subjects.listingOf({
        type: campaign.subjectType,
        id: campaign.subjectId,
      } as Parameters<AdSubjectsService['listingOf']>[0]);
      if (listing !== businessId) throw notCovered;
    }
    return location.phone;
  }

  private async adapter(): Promise<TelephonyAdapter> {
    try {
      return await this.telephony.preferred();
    } catch (error) {
      if (error instanceof TelephonyUnavailableError) {
        throw new AdsRejectedError('unconfigured', 'No telephony provider is configured.');
      }
      throw error;
    }
  }

  private async buy(
    adapter: TelephonyAdapter,
    country: string,
  ): Promise<{ readonly number: string; readonly providerRef: string }> {
    try {
      return await adapter.provisionNumber({
        country,
        voiceUrl: adapter.trackingWebhookUrl('incoming'),
        statusUrl: adapter.trackingWebhookUrl('status'),
      });
    } catch (error) {
      if (error instanceof TelephonyUnavailableError) {
        throw new AdsRejectedError('unconfigured', error.message);
      }
      throw error;
    }
  }

  /**
   * Mark the row released — it forwards nothing from now on — then give it back
   * to the provider. `false` when another caller released it first; that
   * caller asks the provider.
   */
  private async giveBack(number: TrackingNumberRow): Promise<boolean> {
    if (!(await this.store.markReleased(number.id))) return false;
    await this.returnToProvider(number);
    return true;
  }

  /**
   * Ask the provider to take a released number back. A refusal is logged and
   * left for the sweep (q1011); a provider no longer built is recorded as done,
   * because nothing here can reach it.
   */
  private async returnToProvider(number: TrackingNumberRow): Promise<void> {
    const adapter = this.telephony.byName(number.provider);
    if (adapter === undefined) {
      this.logger.warn(`tracking number ${number.id}: provider ${number.provider} is not built`);
    } else {
      try {
        await adapter.releaseNumber(number.providerRef);
      } catch (error) {
        this.logger.warn(
          `tracking number ${number.id} is released here but the provider refused it; the sweep retries: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
    }
    await this.store.markProviderReleased(number.id);
  }

  private async releaseQuietly(adapter: TelephonyAdapter, providerRef: string): Promise<void> {
    try {
      await adapter.releaseNumber(providerRef);
    } catch (error) {
      this.logger.error(
        `a raced tracking number (${providerRef}) could not be released: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
