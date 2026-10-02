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
 *
 * ## Counter codes (q987, TASK-101p)
 *
 * A clicker may ask for a **counter code** for the unit it clicked: eight
 * random letters (`AD_COUNTER_CODE_ALPHABET`) held in Redis, both ways, until
 * the unit's attribution window closes — asking again answers the same code.
 * Staff signed in to **the location the unit was drawn as** redeem it at the
 * till, which credits the unit as `counter` and spends the code. A code that
 * is mistyped, spent, expired or another location's is one refusal
 * (`unknown_code`), so a till cannot tell which.
 */

import { randomInt } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AD_COUNTER_CODE_ALPHABET,
  AD_COUNTER_CODE_LENGTH,
  AdConversionReportSchema,
  AD_CONVERSION_SIGNATURE_TOLERANCE_SECONDS,
  conversionTiming,
  counterCodeOf,
  type AdConversionReceipt,
  type AdCounterCode,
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
    await this.attributionOn();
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

  /* ------------------------------------------------------------ counter codes */

  /**
   * The counter code of a clicked organization unit, minted on the first ask
   * and the same one after. Its id is the clicker's only credential, as for a
   * click beacon; nothing is credited until the location redeems it.
   */
  async counterCode(unitId: string, now = new Date()): Promise<AdCounterCode> {
    await this.attributionOn();
    const memo = await this.memoOf(unitId);
    if (memo === null || memo.locationId === null) {
      throw new AdsRejectedError('unknown_unit', 'No clicked unit has that id.');
    }
    const windowHours = await this.config.get('ads.attribution_window_hours');
    const expires = new Date(new Date(memo.clickedAt).getTime() + windowHours * 3_600_000);
    const seconds = Math.floor((expires.getTime() - now.getTime()) / 1000);
    if (seconds <= 0) {
      throw new AdsRejectedError('outside_window', 'The unit’s attribution window has closed.', {
        timing: 'outside_window',
      });
    }
    const answer = (code: string): AdCounterCode => ({ code, expiresAt: expires.toISOString() });

    const held = await this.counters.client.get(adKeys.unitCounterCode(unitId));
    return answer(held ?? (await this.claimCounterCode(unitId, seconds, MINT_ATTEMPTS)));
  }

  /**
   * A code typed at `businessId`'s till. Credits the unit once as `counter`
   * and spends the code — `duplicate` when the unit had already converted
   * another way, which is still a success the till need not repeat.
   */
  async redeemCounterCode(
    businessId: string,
    typed: string,
    now = new Date(),
  ): Promise<AdConversionReceipt> {
    await this.attributionOn();
    const refused = new AdsRejectedError(
      'unknown_code',
      'No sponsored offer at this location has that code.',
    );
    const code = counterCodeOf(typed);
    if (code === undefined) throw refused;
    const redis = this.counters.client;
    const unitId = await redis.get(adKeys.counterCode(code));
    if (unitId === null) throw refused;
    const memo = await this.memoOf(unitId);
    // Another location's code is the same answer as none: a till learns nothing.
    if (memo === null || memo.locationId !== businessId) throw refused;
    await this.inWindow(new Date(memo.clickedAt), now, now);
    const credited = await this.credit(memo, unitId, 'counter', null, now);
    await redis.del(adKeys.counterCode(code), adKeys.unitCounterCode(unitId));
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

  /**
   * Mint a code for the unit and hold it both ways for `seconds`. A code
   * another unit holds is drawn again (~39 bits make that rare); when two asks
   * for one unit race, the first to claim the unit keeps its code and the
   * other gives its own back.
   */
  private async claimCounterCode(
    unitId: string,
    seconds: number,
    attemptsLeft: number,
  ): Promise<string> {
    if (attemptsLeft === 0) throw new Error('could not mint a counter code');
    const redis = this.counters.client;
    const code = mintCounterCode();
    if ((await redis.set(adKeys.counterCode(code), unitId, 'EX', seconds, 'NX')) !== 'OK') {
      return this.claimCounterCode(unitId, seconds, attemptsLeft - 1);
    }
    if ((await redis.set(adKeys.unitCounterCode(unitId), code, 'EX', seconds, 'NX')) === 'OK') {
      return code;
    }
    await redis.del(adKeys.counterCode(code));
    return (
      (await redis.get(adKeys.unitCounterCode(unitId))) ??
      this.claimCounterCode(unitId, seconds, attemptsLeft - 1)
    );
  }

  private async attributionOn(): Promise<void> {
    if (!(await this.flags.isOn('ads_offline_attribution'))) {
      throw new AdsRejectedError(
        'attribution_unavailable',
        'Offline attribution is not available.',
      );
    }
  }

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

/** How many fresh codes to draw before a collision streak is a fault. */
const MINT_ATTEMPTS = 5;

/** Eight letters of the counter alphabet, from the CSPRNG. */
function mintCounterCode(): string {
  let code = '';
  for (let index = 0; index < AD_COUNTER_CODE_LENGTH; index += 1) {
    code += AD_COUNTER_CODE_ALPHABET.charAt(randomInt(0, AD_COUNTER_CODE_ALPHABET.length));
  }
  return code;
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
