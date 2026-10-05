/**
 * The email fill — `EMAIL_ADS` (P106e · `MON-3`; feature map §39 "Email &
 * newsletter advertising": "frequency caps, suppression for premium members";
 * ADR-166 §4).
 *
 * One page of one send, in order:
 *
 * 1. the template carries ads, `ads` and `email_ads` are on for the send's
 *    country, `ads.email.frequency_cap` is set there, a slot is open and an
 *    approved booking is running whose campaign is live — otherwise nobody
 *    gets a unit;
 * 2. a recipient the page already decided keeps that decision (a retry);
 * 3. for the rest: **premium** is `can(ads.free)` per account — a throw is
 *    premium, the fail-toward-showing-less rule of a serve — and **recent** is
 *    the frequency window; `allocateEmailAds` decides;
 * 4. the decision is remembered **before** sends are taken from the bookings,
 *    so a crash in between under-counts (JEIGER's loss) rather than charging
 *    a booking for an email nobody received; a booking that ran out to a
 *    concurrent page loses the recipients it could not cover;
 * 5. each recipient's window gains its units, each booking's send group is
 *    recorded (its id is the click token), the slots' day counts grow.
 *
 * Nothing here throws to the sender.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  EMAIL_AD_CLICK_PARAM,
  EMAIL_AD_POSITIONS,
  NO_EMAIL_AD,
  NO_EMAIL_ADS,
  adDestinationOf,
  allocateEmailAds,
  isEmailAdTemplate,
  type EmailAdFrequencyCap,
  type EmailAdPosition,
  type EmailAdSlotCounts,
  type EmailAdUnitVariables,
  type EmailAdsVariables,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AdCandidateCache, type AdCandidate } from '../serving/ad-candidate.cache.js';
import { EmailAdMemory, type RememberedUnits } from './email-ad-memory.service.js';
import { EmailAdStore, type BookingRow, type SlotRow } from './email-ad.store.js';
import {
  NO_EMAIL_AD_GROUP,
  type EmailAdFill,
  type EmailAdFillRequest,
  type EmailAdsPort,
} from './email-ads.port.js';

interface Ready {
  readonly cap: EmailAdFrequencyCap;
  readonly slots: readonly SlotRow[];
  readonly bookings: readonly BookingRow[];
  readonly live: ReadonlyMap<string, AdCandidate>;
}

@Injectable()
export class EmailAdFiller implements EmailAdsPort {
  private readonly logger = new Logger(EmailAdFiller.name);

  constructor(
    private readonly store: EmailAdStore,
    private readonly memory: EmailAdMemory,
    private readonly candidates: AdCandidateCache,
    private readonly flags: FlagsService,
    private readonly entitlements: EntitlementResolver,
    private readonly config: ConfigStore,
  ) {}

  async unitsFor(request: EmailAdFillRequest): Promise<EmailAdFill> {
    const userIds = [...new Set(request.userIds)];
    if (userIds.length === 0) return { groups: [] };
    try {
      return await this.decide(request, userIds);
    } catch (error) {
      this.logger.error(
        `no email ads for ${request.sendKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return nobody(userIds);
    }
  }

  private async decide(
    request: EmailAdFillRequest,
    userIds: readonly string[],
  ): Promise<EmailAdFill> {
    if (!isEmailAdTemplate(request.templateKey)) return nobody(userIds);
    if (await this.memory.isNone(request.sendKey)) return nobody(userIds);
    const now = request.now ?? new Date();

    const keys = await this.memory.recipientKeys(userIds);
    const keyOf = (userId: string): string => keys.get(userId) ?? userId;
    const remembered = new Map(await this.memory.remembered(request.sendKey, [...keys.values()]));
    const fresh = userIds.filter((userId) => !remembered.has(keyOf(userId)));

    const ready = fresh.length > 0 ? await this.ready(request, now) : null;
    if (fresh.length > 0) {
      if (ready === null && remembered.size === 0) {
        // Decided as a whole: one marker rather than a field per recipient.
        await this.memory.markNone(request.sendKey);
        return nobody(userIds);
      }
      const decided =
        ready === null
          ? await this.rememberNone(request.sendKey, fresh.map(keyOf))
          : await this.allocate(request, ready, fresh, keyOf, now);
      for (const [key, units] of decided) remembered.set(key, units);
    }

    // Every booking anybody holds — live or not: a retry renders and groups by
    // what was decided, never by what is running now, so its keys never move.
    const held = new Map<string, number>();
    for (const userId of userIds) {
      for (const id of Object.values(remembered.get(keyOf(userId)) ?? {})) {
        held.set(id, (held.get(id) ?? 0) + 1);
      }
    }
    if (held.size === 0) return nobody(userIds);
    const bookingById = new Map(
      (await this.store.bookingsByIds([...held.keys()])).map((booking) => [booking.id, booking]),
    );
    const live = ready?.live ?? (await this.liveCampaigns(now));
    const tokens = await this.store.tokensOf(request.sendKey, [...held.keys()]);
    const day = now.toISOString().slice(0, 10);
    for (const [bookingId, count] of held) {
      if (tokens.has(bookingId) || !bookingById.has(bookingId)) continue;
      // oxlint-disable-next-line no-await-in-loop -- rare: the recovery of an interrupted page.
      tokens.set(bookingId, await this.store.recordSend(bookingId, request.sendKey, day, count));
    }

    const base = (await this.config.get('notification.web_base_url')).replace(/\/+$/u, '');
    const groups = new Map<string, { userIds: string[]; ads: EmailAdsVariables }>();
    for (const userId of userIds) {
      const units = remembered.get(keyOf(userId)) ?? {};
      const key = groupKeyOf(units);
      const group = groups.get(key) ?? {
        userIds: [],
        ads: {
          top: this.unit(units.top, bookingById, live, tokens, base),
          bottom: this.unit(units.bottom, bookingById, live, tokens, base),
        },
      };
      group.userIds.push(userId);
      groups.set(key, group);
    }
    return {
      groups: [...groups].map(([key, group]) => ({ key, userIds: group.userIds, ads: group.ads })),
    };
  }

  private async rememberNone(
    sendKey: string,
    keys: readonly string[],
  ): Promise<Map<string, RememberedUnits>> {
    const decided = new Map<string, RememberedUnits>(keys.map((key) => [key, {}]));
    await this.memory.remember(sendKey, decided);
    return decided;
  }

  private async liveCampaigns(now: Date): Promise<Map<string, AdCandidate>> {
    return new Map(
      (await this.candidates.candidates(now))
        .filter((candidate) => candidate.kind === 'auction' && candidate.owner.type === 'business')
        .map((candidate) => [candidate.campaignId, candidate]),
    );
  }

  /** Steps 1: everything that must hold before anybody is asked about. */
  private async ready(request: EmailAdFillRequest, now: Date): Promise<Ready | null> {
    const flagContext = request.country === null ? {} : { country: request.country };
    if (!(await this.flags.isOn('ads', flagContext))) return null;
    if (!(await this.flags.isOn('email_ads', flagContext))) return null;
    let cap: EmailAdFrequencyCap;
    try {
      cap = await this.config.get(
        'ads.email.frequency_cap',
        request.country === null ? {} : { region: request.country },
      );
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
    const slots = await this.store.openSlotsOf(request.templateKey);
    if (slots.length === 0) return null;
    const day = now.toISOString().slice(0, 10);
    const running = await this.store.liveBookings(
      slots.map((slot) => slot.id),
      day,
    );
    if (running.length === 0) return null;
    const live = await this.liveCampaigns(now);
    const bookings = running.filter((booking) => live.has(booking.campaignId));
    if (bookings.length === 0) return null;
    return { cap, slots, bookings, live };
  }

  /** Steps 3–5 for the recipients the page has not decided yet. */
  private async allocate(
    request: EmailAdFillRequest,
    ready: Ready,
    fresh: readonly string[],
    keyOf: (userId: string) => string,
    now: Date,
  ): Promise<Map<string, RememberedUnits>> {
    const positionOf = new Map(ready.slots.map((slot) => [slot.id, slot.position]));
    const slotOf = new Map(ready.slots.map((slot) => [slot.position, slot.id]));
    const [premium, recent] = await Promise.all([
      Promise.all(fresh.map((userId) => this.isPremium(userId, request.country))),
      this.memory.recent(fresh.map(keyOf), ready.cap.windowDays, now),
    ]);
    const allocation = allocateEmailAds({
      positions: ready.slots.map((slot) => slot.position),
      bookings: ready.bookings.flatMap((booking) => {
        const position = positionOf.get(booking.slotId);
        return position === undefined
          ? []
          : [
              {
                id: booking.id,
                position,
                advertiserKey: booking.businessId,
                remaining: booking.maxSends - booking.sends,
                delivered: booking.sends,
                maxSends: booking.maxSends,
              },
            ];
      }),
      recipients: fresh.map((userId, index) => ({
        key: keyOf(userId),
        premium: premium[index] ?? true,
        recent: recent.get(keyOf(userId)) ?? 0,
      })),
      cap: ready.cap,
    });

    // 4. Remember first, then take the sends.
    const decided = new Map<string, RememberedUnits>(
      fresh.map((userId) => [keyOf(userId), allocation.assignments.get(keyOf(userId)) ?? {}]),
    );
    await this.memory.remember(request.sendKey, decided);

    const wanted = new Map<string, number>();
    for (const units of decided.values()) {
      for (const id of Object.values(units)) wanted.set(id, (wanted.get(id) ?? 0) + 1);
    }
    const granted = new Map<string, number>();
    for (const [bookingId, count] of wanted) {
      // oxlint-disable-next-line no-await-in-loop -- one atomic grant per booking.
      granted.set(bookingId, await this.store.grant(bookingId, count, now));
    }
    const counts = new Map<EmailAdPosition, EmailAdSlotCounts>(
      EMAIL_AD_POSITIONS.flatMap((position) => {
        const tally = allocation.counts[position];
        return tally === undefined ? [] : [[position, { ...tally }]];
      }),
    );
    const trimmed = new Map<string, RememberedUnits>();
    for (const [key, units] of decided) {
      const kept: Partial<Record<EmailAdPosition, string>> = {};
      let changed = false;
      for (const [position, id] of Object.entries(units) as [EmailAdPosition, string][]) {
        const left = granted.get(id) ?? 0;
        if (left > 0) {
          granted.set(id, left - 1);
          kept[position] = id;
        } else {
          changed = true;
          const tally = counts.get(position);
          if (tally !== undefined) {
            counts.set(position, {
              ...tally,
              filled: tally.filled - 1,
              unfilled: tally.unfilled + 1,
            });
          }
        }
      }
      if (changed) trimmed.set(key, kept);
      decided.set(key, kept);
    }
    if (trimmed.size > 0) await this.memory.remember(request.sendKey, trimmed);

    // 5.
    const day = now.toISOString().slice(0, 10);
    const delivered = new Map<string, number>();
    for (const [key, units] of decided) {
      const positions = Object.keys(units) as EmailAdPosition[];
      if (positions.length === 0) continue;
      // oxlint-disable-next-line no-await-in-loop -- at most a page of small writes.
      await this.memory.noteReceived(key, request.sendKey, positions, ready.cap.windowDays, now);
      for (const id of Object.values(units)) delivered.set(id, (delivered.get(id) ?? 0) + 1);
    }
    for (const [bookingId, count] of delivered) {
      // oxlint-disable-next-line no-await-in-loop
      await this.store.recordSend(bookingId, request.sendKey, day, count);
    }
    for (const [position, tally] of counts) {
      const slotId = slotOf.get(position);
      if (slotId === undefined || tally.considered === 0) continue;
      // oxlint-disable-next-line no-await-in-loop -- at most two slots.
      await this.store.addSlotDay(slotId, day, tally);
    }
    return decided;
  }

  /** `ads.free` in force for the account; a question that cannot be answered is a yes. */
  private async isPremium(userId: string, country: string | null): Promise<boolean> {
    try {
      const decision = await this.entitlements.can(
        { userId, ...(country === null ? {} : { country }) },
        'ads.free',
        { consume: false },
      );
      return decision.allowed;
    } catch (error) {
      this.logger.warn(
        `could not ask ads.free for an email recipient; treating as premium: ${error instanceof Error ? error.message : String(error)}`,
      );
      return true;
    }
  }

  private unit(
    bookingId: string | undefined,
    bookings: ReadonlyMap<string, BookingRow>,
    live: ReadonlyMap<string, AdCandidate>,
    tokens: ReadonlyMap<string, string>,
    base: string,
  ): EmailAdUnitVariables {
    if (bookingId === undefined) return NO_EMAIL_AD;
    const booking = bookings.get(bookingId);
    const candidate = booking === undefined ? undefined : live.get(booking.campaignId);
    const token = tokens.get(bookingId);
    // A remembered booking that stopped running since the first attempt shows nothing.
    if (candidate === undefined || token === undefined) return NO_EMAIL_AD;
    const url = new URL(`${base}${adDestinationOf(candidate.subject)}`);
    url.searchParams.set(EMAIL_AD_CLICK_PARAM, token);
    return {
      shown: true,
      headline: candidate.creative.headline,
      body: candidate.creative.body ?? '',
      cta: candidate.creative.cta,
      url: url.toString(),
    };
  }
}

function nobody(userIds: readonly string[]): EmailAdFill {
  return { groups: [{ key: NO_EMAIL_AD_GROUP, userIds: [...userIds], ads: NO_EMAIL_ADS }] };
}

/**
 * One key per distinct pair of **decided** units; the recipients given none
 * share `none`. Derived from the decision alone, so a retry keeps it.
 */
function groupKeyOf(units: RememberedUnits): string {
  if (units.top === undefined && units.bottom === undefined) return NO_EMAIL_AD_GROUP;
  return `${units.top ?? '-'}.${units.bottom ?? '-'}`;
}
