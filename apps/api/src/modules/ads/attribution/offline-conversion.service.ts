/**
 * The Conversion API and Store Visits (P101d · `ADS-3`; feature map §26 row 4;
 * ADR-144).
 *
 * ## A unit remembers its click, never its viewer
 *
 * A **valid** click on an organization's `enterprise` unit stores a memo under
 * the unit's id (`ads:cv:<impressionId>`) for `ads.attribution_window_hours`
 * plus `ads.offline_attribution.reportLagHours`: the campaign, placement and
 * campaign day it counted on, the location it was drawn as, and when it was
 * clicked. That memo is all either source reads:
 *
 * - **Conversion API.** The organization's server posts `{ unitId,
 *   conversionId, occurredAt }`, signed with one of its conversion keys. A
 *   forged signature, an unknown key, a revoked key, or another
 *   organization's key are one refusal (`invalid_signature`); a unit id that
 *   is not one of the organization's clicked units — invented, another
 *   advertiser's, or forgotten — is `unknown_unit`; `conversionTiming` refuses
 *   one before the click, after the window, from the future, or past the lag.
 * - **Store Visits.** A signed-in viewer's valid click also leaves P79's
 *   per-account memo at the location (`ads:attr:b`); a **check-in** there
 *   (a reservation marked `arrived`, a waitlist party `seated`) inside the
 *   window credits that click's unit. Nothing about where anybody was is read
 *   or kept — the location is the one the unit was drawn as (q985).
 *
 * ## Once
 *
 * `ad_offline_conversions.impression_id` is unique, so a unit converts once
 * whichever source hears it first; `(organization_id, external_id)` makes the
 * advertiser's own id idempotent. Only a newly inserted row raises the
 * campaign's `conv` counter for the click's placement and day — the same
 * `ad_daily_stats.conversions` an RSVP raises — so a report and a replay can
 * never count twice.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AdConversionReportSchema,
  AD_CONVERSION_SIGNATURE_TOLERANCE_SECONDS,
  conversionTiming,
  type AdConversionReceipt,
  type AdConversionSource,
  type AdPlacement,
} from '@jeiger/contracts';
import { verifyWebhookSignature } from '@jeiger/contracts/webhook-crypto';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import { adKeys } from '../ads.constants.js';
import { AdsRejectedError } from '../ads.errors.js';
import type { ImpressionRecord } from '../serving/ad-server.service.js';
import { AdCountersService } from '../serving/ad-counters.service.js';
import type { AttributionMemo } from '../serving/click.service.js';
import { AttributionStore } from './attribution.store.js';

/** What a clicked enterprise unit remembers, keyed by its id. */
export interface UnitClickMemo {
  readonly campaignId: string;
  readonly organizationId: string;
  readonly placement: AdPlacement;
  readonly day: string;
  readonly month: string;
  readonly locationId: string | null;
  readonly clickedAt: string;
}

/** A check-in another module announced: who, where, when — read, never kept. */
export interface CheckIn {
  readonly userId: string;
  readonly businessId: string;
  readonly at: Date;
}

@Injectable()
export class OfflineConversionService {
  private readonly logger = new Logger(OfflineConversionService.name);

  constructor(
    private readonly store: AttributionStore,
    private readonly counters: AdCountersService,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
  ) {}

  /* ------------------------------------------------------------- the memo */

  /** A valid click on an organization's unit: remember it under the unit's id. */
  async rememberClick(impressionId: string, record: ImpressionRecord, at: Date): Promise<void> {
    if (record.owner.type !== 'organization') return;
    const memo: UnitClickMemo = {
      campaignId: record.campaignId,
      organizationId: record.owner.id,
      placement: record.placement,
      day: record.day,
      month: record.month,
      locationId: record.locationId ?? null,
      clickedAt: at.toISOString(),
    };
    await this.counters.client.set(
      adKeys.unitClick(impressionId),
      JSON.stringify(memo),
      'EX',
      await this.memoSeconds(),
    );
  }

  /* -------------------------------------------------------- Conversion API */

  /**
   * One signed report. `keyId` and `signature` are the two headers; `raw` is
   * the body exactly as it arrived, because the HMAC is over those bytes.
   */
  async report(
    keyId: string | undefined,
    signature: string | undefined,
    raw: Buffer,
    now = new Date(),
  ): Promise<AdConversionReceipt> {
    if (!(await this.flags.isOn('ads_offline_attribution'))) {
      throw new AdsRejectedError(
        'attribution_unavailable',
        'Offline attribution is not available.',
      );
    }
    const key = await this.verifiedKey(keyId, signature, raw, now);
    const report = parseReport(raw);

    const memo = await this.memoOf(report.unitId);
    // Another organization's unit is the same answer as an invented one.
    if (memo?.organizationId !== key.organizationId) {
      throw new AdsRejectedError('unknown_unit', 'No clicked unit of yours has that id.');
    }
    await this.inWindow(new Date(memo.clickedAt), new Date(report.occurredAt), now);
    await this.store.touchKey(key.id, now);
    const credited = await this.credit(
      memo,
      report.unitId,
      'api',
      report.conversionId,
      new Date(report.occurredAt),
    );
    return { status: credited ? 'attributed' : 'duplicate' };
  }

  /* ----------------------------------------------------------- Store Visits */

  /**
   * A check-in at a location. Best-effort, the listener's posture: a visit
   * that cannot be credited is logged, never redelivered.
   */
  async storeVisit(checkIn: CheckIn): Promise<boolean> {
    try {
      if (!(await this.flags.isOn('ads_offline_attribution'))) return false;
      const raw = await this.counters.client.get(
        adKeys.attributionBusiness(checkIn.userId, checkIn.businessId),
      );
      if (raw === null) return false;
      const click = JSON.parse(raw) as AttributionMemo;
      // A memo from before P101d, or a business's own campaign: no unit to credit.
      if (click.impressionId === undefined) return false;
      const memo = await this.memoOf(click.impressionId);
      if (memo === null || memo.locationId !== checkIn.businessId) return false;
      const timing = conversionTiming({
        clickedAt: new Date(memo.clickedAt),
        occurredAt: checkIn.at,
        receivedAt: checkIn.at,
        windowHours: await this.config.get('ads.attribution_window_hours'),
        reportLagHours: 0,
      });
      if (timing !== 'ok') return false;
      return await this.credit(memo, click.impressionId, 'store_visit', null, checkIn.at);
    } catch (error) {
      this.logger.warn(
        `could not credit a store visit: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /* --------------------------------------------------------------- private */

  private async credit(
    memo: UnitClickMemo,
    impressionId: string,
    source: AdConversionSource,
    externalId: string | null,
    occurredAt: Date,
  ): Promise<boolean> {
    const inserted = await this.store.insertConversion({
      campaignId: memo.campaignId,
      organizationId: memo.organizationId,
      impressionId,
      source,
      placement: memo.placement,
      campaignDay: memo.day,
      locationId: memo.locationId,
      externalId,
      occurredAt,
    });
    if (inserted) {
      await this.counters.attributed(
        'conversion',
        { id: memo.campaignId, day: memo.day, month: memo.month },
        memo.placement,
      );
    }
    return inserted;
  }

  private async verifiedKey(
    keyId: string | undefined,
    signature: string | undefined,
    raw: Buffer,
    now: Date,
  ): Promise<{ readonly id: string; readonly organizationId: string }> {
    const refused = new AdsRejectedError('invalid_signature', 'The signature does not verify.');
    if (keyId === undefined || !UUID.test(keyId) || signature === undefined) throw refused;
    const key = await this.store.findKey(keyId);
    if (key === null || key.revokedAt !== null) throw refused;
    const secret = this.vault.open('ad_conversion_keys.secret', key.secretEncrypted);
    const valid = verifyWebhookSignature(
      secret,
      raw.toString('utf8'),
      signature,
      now,
      AD_CONVERSION_SIGNATURE_TOLERANCE_SECONDS,
    );
    if (!valid) throw refused;
    return { id: key.id, organizationId: key.organizationId };
  }

  private async inWindow(clickedAt: Date, occurredAt: Date, now: Date): Promise<void> {
    const rules = await this.config.get('ads.offline_attribution');
    const timing = conversionTiming({
      clickedAt,
      occurredAt,
      receivedAt: now,
      windowHours: await this.config.get('ads.attribution_window_hours'),
      reportLagHours: rules.reportLagHours,
    });
    if (timing !== 'ok') {
      throw new AdsRejectedError(
        'outside_window',
        'The conversion is not inside the unit’s attribution window.',
        { timing },
      );
    }
  }

  private async memoOf(impressionId: string): Promise<UnitClickMemo | null> {
    const raw = await this.counters.client.get(adKeys.unitClick(impressionId));
    if (raw === null) return null;
    try {
      const memo = JSON.parse(raw) as UnitClickMemo;
      return typeof memo.campaignId === 'string' && typeof memo.clickedAt === 'string'
        ? memo
        : null;
    } catch {
      return null;
    }
  }

  private async memoSeconds(): Promise<number> {
    const hours = await this.config.get('ads.attribution_window_hours');
    const rules = await this.config.get('ads.offline_attribution');
    return (hours + rules.reportLagHours) * 3600;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The body, or `unknown_unit`'s sibling refusal for a body that is not a report. */
function parseReport(raw: Buffer): {
  readonly unitId: string;
  readonly conversionId: string;
  readonly occurredAt: string;
} {
  let value: unknown;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    value = undefined;
  }
  const parsed = AdConversionReportSchema.safeParse(value);
  if (!parsed.success) {
    throw new AdsRejectedError('invalid_report', 'The body is not a conversion report.', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
