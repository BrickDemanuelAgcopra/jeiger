/**
 * A click on a sponsored unit (P79; PDD §13 "invalid-click filtering by
 * device/IP heuristics"; feature map §39; PRD §12 q509).
 *
 * The impression id is the unit's only bearer token: 128 random bits, alive in
 * Redis for the click window with everything a click must be judged and priced
 * by. So the route needs no session and trusts nothing the client says but the
 * id.
 *
 * `classifyClick` decides; this reads its inputs:
 *
 * - **duplicate** — `SET NX` on the impression's clicked marker, so a second
 *   click on one impression is caught atomically, whoever sends it;
 * - **viewer mismatch** — a click from a different viewer than the one served
 *   is a token that travelled;
 * - **self click** — a member of the advertising business (any role there);
 * - **too fast**, **viewer velocity**, **network velocity** — the rules in
 *   `ads.invalid_click_rules`.
 *
 * An invalid click is **counted and never charged**. A valid CPC click is
 * charged at the price fixed when it was served, clipped to what is left of
 * the day's and month's budget (`AdCountersService.takeUpTo`). The answer is the same
 * either way — the destination — so a fraudster learns nothing.
 *
 * A signed-in viewer's valid click is remembered for attribution: a lead or a
 * conversion within `ads.attribution_window_hours` is credited to it.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  MILLIS_PER_MINOR,
  chargeMillis,
  classifyClick,
  locationBudgetId,
  type AdCampaignOwner,
} from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { adKeys } from '../ads.constants.js';
import { RetargetingService } from '../audiences/retargeting.service.js';
import { OfflineConversionService } from '../attribution/offline-conversion.service.js';
import { AdCountersService, type CampaignClock } from './ad-counters.service.js';
import type { ImpressionRecord } from './ad-server.service.js';
import type { SponsoredClickOutcome, SponsoredClicksPort } from './sponsored-units.port.js';
import { ViewerKeysService } from './viewer-keys.service.js';

export interface ClickRequest {
  readonly impressionId: string;
  readonly userId?: string | undefined;
  readonly ip?: string | undefined;
  readonly userAgent?: string | undefined;
  readonly now?: Date | undefined;
}

/** What the attribution memo holds. */
export interface AttributionMemo {
  readonly campaignId: string;
  readonly placement: ImpressionRecord['placement'];
  readonly day: string;
  readonly month: string;
  /**
   * P101d · the unit that was clicked, so a Store Visit credits it rather than
   * the campaign at large. Absent on a memo written before P101d.
   */
  readonly impressionId?: string | undefined;
}

@Injectable()
export class ClickService implements SponsoredClicksPort {
  private readonly logger = new Logger(ClickService.name);

  constructor(
    private readonly counters: AdCountersService,
    private readonly viewers: ViewerKeysService,
    private readonly rbac: RbacService,
    private readonly config: ConfigStore,
    // P101d · optional so a hand-built click service (and a test) remembers no unit.
    @Optional() private readonly offline?: OfflineConversionService,
    // P101g · optional so a hand-built click service remembers nobody for retargeting.
    @Optional() private readonly retargeting?: RetargetingService,
  ) {}

  /** The destination to open, or `null` for an impression that has expired. */
  async click(request: ClickRequest): Promise<string | null> {
    return (await this.judge(request))?.destination ?? null;
  }

  /**
   * TASK-322 · `SPONSORED_CLICKS.record`: a click that happened on the server
   * (a quote request delivered to a sponsored business), judged and charged by
   * exactly the rules a reported click is.
   */
  async record(request: ClickRequest): Promise<SponsoredClickOutcome | null> {
    const judged = await this.judge(request);
    if (judged === null) return null;
    return {
      campaignId: judged.campaignId,
      subjectId: judged.subjectId,
      charged: judged.charged,
      costMillis: judged.costMillis,
    };
  }

  /** TASK-322 · what an unexpired impression promotes; nothing is recorded. */
  async subjectOf(impressionId: string): Promise<string | null> {
    const raw = await this.counters.client.get(adKeys.impression(impressionId));
    return raw === null ? null : (parseRecord(raw)?.subject.id ?? null);
  }

  /** Judge one click, charge it when it is valid, and say what happened. */
  private async judge(request: ClickRequest): Promise<{
    readonly destination: string;
    readonly campaignId: string;
    readonly subjectId: string;
    readonly charged: boolean;
    readonly costMillis: number;
  } | null> {
    const now = request.now ?? new Date();
    const redis = this.counters.client;
    const raw = await redis.get(adKeys.impression(request.impressionId));
    const record = raw === null ? null : parseRecord(raw);
    // Past the click window the record is gone: nothing to judge, nothing to bill.
    if (record === null) return null;
    const rules = await this.config.get('ads.invalid_click_rules');

    const clock: CampaignClock = { id: record.campaignId, day: record.day, month: record.month };
    const said = {
      destination: record.destination,
      campaignId: record.campaignId,
      subjectId: record.subject.id,
    };
    const viewerKey = await this.viewers.viewerKey(
      request.userId,
      request.ip,
      request.userAgent,
      now,
    );
    const firstClick =
      (await redis.set(
        adKeys.clicked(request.impressionId),
        '1',
        'EX',
        rules.clickWindowMinutes * 60,
        'NX',
      )) === 'OK';
    const [viewerClicks, networkClicks, member] = await Promise.all([
      redis.get(adKeys.viewerClicks(viewerKey, record.campaignId, record.day)),
      this.countNetworkClick(request.ip, now),
      this.isAdvertiser(request.userId, record),
    ]);

    const invalid = classifyClick(
      {
        servedAt: new Date(record.servedAt),
        servedViewerKey: record.viewerKey,
        clickedAt: now,
        viewerKey,
        alreadyClicked: !firstClick,
        advertiserMember: member,
        viewerClicksToday: Number(viewerClicks ?? 0) || 0,
        ipClicksLastHour: networkClicks,
      },
      rules,
    );
    if (invalid !== null) {
      await this.counters.invalidClick(clock, record.placement);
      this.logger.debug(`invalid click on ${record.campaignId}: ${invalid}`);
      return { ...said, charged: false, costMillis: 0 };
    }

    const cost = await this.clickCost(record, clock);
    await this.counters.click(clock, record.placement, viewerKey, cost);
    // TASK-335 · an organization's paid click also counts for the location the unit was drawn
    // as, which is what its own daily budget is checked against at the next serve.
    if (cost > 0 && record.locationId !== undefined && record.owner.type === 'organization') {
      await this.counters.reserve(
        { ...clock, id: locationBudgetId(record.campaignId, record.locationId) },
        cost,
        Number.MAX_SAFE_INTEGER,
        null,
      );
    }

    if (request.userId !== undefined)
      await this.remember(request.userId, record, request.impressionId);
    // P101d · an organization's unit remembers its click for the Conversion API (ADR-144).
    await this.offline?.rememberClick(request.impressionId, record, now);
    // P101g · a valid click on a unit the serve remembered: the organization's `clicked` list (ADR-145).
    if (record.retarget === true && record.owner.type === 'organization') {
      await this.retargeting?.remember(record.owner.id, viewerKey, ['seen', 'clicked'], now);
    }
    return { ...said, charged: true, costMillis: cost };
  }

  /** A CPC click's charge, taken from the budget and clipped to what was left. CPM and promotions cost nothing here. */
  private async clickCost(record: ImpressionRecord, clock: CampaignClock): Promise<number> {
    if (
      record.bidModel !== 'cpc' ||
      record.priceMinor === null ||
      record.dailyBudgetMinor === null
    ) {
      return 0;
    }
    // P101c · an enterprise line's campaigns share the line's counters (`budgetId`).
    const budget: CampaignClock =
      record.budgetId === undefined ? clock : { ...clock, id: record.budgetId };
    return this.counters.takeUpTo(
      budget,
      chargeMillis('cpc', 'click', record.priceMinor),
      record.dailyBudgetMinor * MILLIS_PER_MINOR,
      record.monthlyBudgetMinor === null ? null : record.monthlyBudgetMinor * MILLIS_PER_MINOR,
    );
  }

  private async countNetworkClick(ip: string | undefined, now: Date): Promise<number> {
    const network = await this.viewers.networkKey(ip, now);
    if (network === null) return 0;
    const hour = Math.floor(now.getTime() / 3_600_000);
    const key = adKeys.networkClicks(network, hour);
    const count = await this.counters.client.incr(key);
    await this.counters.client.expire(key, 2 * 3600);
    return count;
  }

  /** Any role at the advertising business makes the viewer one of its own. */
  /**
   * Is the clicker the advertiser? — `classifyClick`'s `self_click`.
   *
   * For a business that is "holds a grant at it"; for P87a's organizer it is
   * simply "is them", which needs no RBAC read and cannot fail. Both err the
   * same way: an unanswerable membership is treated as the advertiser's own,
   * because an uncertain click is not a reason to bill somebody.
   */
  private async isAdvertiser(
    userId: string | undefined,
    record: Pick<ImpressionRecord, 'owner' | 'subject'>,
  ): Promise<boolean> {
    const owner: AdCampaignOwner = record.owner;
    if (userId === undefined) return false;
    if (owner.type === 'organizer') return userId === owner.id;
    // P101c · an organization's own people work at the organization or at the
    // location the unit was drawn as; a grant at either is a self-click.
    const scopes = new Set([owner.id]);
    if (owner.type === 'organization' && record.subject.type === 'business')
      scopes.add(record.subject.id);
    try {
      const grants = await this.rbac.grantsOf(userId);
      return grants.some((grant) => grant.scopeId !== null && scopes.has(grant.scopeId));
    } catch {
      // Unknown membership is not a reason to bill: treat as the business's own.
      return true;
    }
  }

  private async remember(
    userId: string,
    record: ImpressionRecord,
    impressionId: string,
  ): Promise<void> {
    const hours = await this.config.get('ads.attribution_window_hours');
    const memo: AttributionMemo = {
      campaignId: record.campaignId,
      placement: record.placement,
      day: record.day,
      month: record.month,
      impressionId,
    };
    const value = JSON.stringify(memo);
    const redis = this.counters.client;
    await redis.set(
      adKeys.attributionSubject(userId, record.subject.type, record.subject.id),
      value,
      'EX',
      hours * 3600,
    );
    // A lead is a conversation opened with a *business*, so an organizer's
    // boost has nothing to attribute one to (P87a). The subject memo above
    // still records the click, which is what an RSVP conversion reads.
    // P101c · an organization's lead is a conversation with the location the unit was drawn as;
    // P101d · a Spotlight's product is drawn at its listing (`locationId`), and so is its lead.
    const leadBusinessId =
      record.owner.type === 'business'
        ? record.owner.id
        : record.owner.type === 'organization'
          ? (record.locationId ?? (record.subject.type === 'business' ? record.subject.id : null))
          : null;
    if (leadBusinessId !== null) {
      await redis.set(
        adKeys.attributionBusiness(userId, leadBusinessId),
        value,
        'EX',
        hours * 3600,
      );
    }
  }
}

function parseRecord(raw: string): ImpressionRecord | null {
  try {
    const value = JSON.parse(raw) as ImpressionRecord;
    return typeof value.campaignId === 'string' ? value : null;
  } catch {
    return null;
  }
}
