/* oxlint-disable no-await-in-loop -- the consent scan is a keyset walk: each page's cursor is
   the previous page's last id, so the pages cannot be read in parallel. */
/**
 * Platform email and push campaigns (P90d · TASK-090d; `CMS-1`; feature map
 * §35 row 6; PRD §12 q731 — decided 2026-09-26).
 *
 * ## Who it reaches
 *
 * Every account that **opted in to marketing** (`notification_preferences`,
 * family `marketing`, `marketing_opt_in`, off by default, in every region) and
 * whose home location is inside the campaign's country or city. Consent is this
 * module's table, so the fan-out pages through the *consenting* accounts —
 * a small set, since nobody starts opted in — and asks `PLACE_RESIDENTS`
 * (profile) which of each page live in the place. The port can only narrow a
 * list it is given; nothing here can enumerate a city's residents.
 *
 * ## How email reaches an account
 *
 * The engine emails only an address its caller supplies (q247, open for every
 * other family). For this family alone the fan-out asks identity's
 * `ACCOUNT_CONTACTS` for each recipient's **verified** address and language and
 * puts them on the recipient — the product owner's decision, and the reason
 * this module runs only where identity does (`api-core`, `api-worker`), never
 * in `notification-worker`. The dispatcher then asks consent again per
 * recipient and channel (`notificationPreferenceAllows`), so an account that
 * opted out between the page and the send is refused and logged `opted_out`.
 *
 * ## Order inside a send
 *
 * Flag → shape → place → consenting count (0 is a refusal) → lock the place →
 * the per-place window (`marketing.campaign_limit`) → insert + `admin_audit`
 * in one transaction → **after commit**, enqueue page 0. Each page records its
 * count once (`marketing_campaign_pages`), and its trigger is keyed on the page,
 * so a redelivered page sends nothing twice.
 *
 * ## Email ads (P106e · ADR-166 §4)
 *
 * An emailing page asks the ads module's `EMAIL_ADS` which recipients get
 * which sponsored units, and triggers **once per group** with that group's
 * `ads` variable. The recipients given none keep the page's own key; every
 * other group's key is the page's plus the group's, and the fill answers a
 * retried page the same groups, so nothing is sent twice. Without the port (a
 * root with no ads module) or for a push-only campaign, every page is one
 * trigger with no units, as before.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  NO_EMAIL_ADS,
  MARKETING_BODY_MAX,
  MARKETING_CAMPAIGN_CHANNELS,
  MARKETING_CAMPAIGN_TEMPLATE_KEY,
  MARKETING_TITLE_MAX,
  MarketingAudienceSchema,
  MarketingCampaignRequestSchema,
  broadcastThrottleDecision,
  marketingFanoutKey,
  type BroadcastWindowLimit,
  type MarketingAudience,
  type MarketingAudiencePreview,
  type MarketingCampaign,
  type MarketingCampaignChannel,
  type MarketingCampaignList,
  type MarketingCampaignRules,
  type MarketingPlace,
} from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import {
  ACCOUNT_CONTACTS,
  type AccountContactsPort,
} from '../../identity/account/account-contacts.port.js';
import {
  PLACE_RESIDENTS,
  type PlaceResidentsPort,
} from '../../profile/discovery/place-residents.port.js';
import type { NotificationRecipient } from '../notification.types.js';
import { NotificationsService } from '../notifications.service.js';
import {
  campaignMissing,
  campaignsOff,
  campaignThrottled,
  emptyCampaignAudience,
  invalidCampaign,
  type CampaignFieldError,
} from './campaign-errors.js';
import { MARKETING_FANOUT_JOB, MARKETING_QUEUE, type MarketingFanoutJob } from './campaign.jobs.js';
import {
  EMAIL_ADS,
  NO_EMAIL_AD_GROUP,
  type EmailAdGroup,
  type EmailAdsPort,
} from '../../ads/email/email-ads.port.js';
import { CampaignStore, type CampaignRow } from './campaign.store.js';

export const CAMPAIGN_AUDIT_ACTION = 'marketing.campaign.send';
export const CAMPAIGN_AUDIT_ENTITY = 'marketing_campaign';

/** A scan of the consenting accounts reads this many per query. */
const SCAN_PAGE = 1_000;
/** A country list is short; one read covers it. */
const COUNTRY_LIST_LIMIT = 500;

export interface FanOutResult {
  readonly addressed: number;
  readonly next: MarketingFanoutJob | null;
}

@Injectable()
export class MarketingCampaignService {
  private readonly logger = new Logger(MarketingCampaignService.name);

  constructor(
    private readonly store: CampaignStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly locations: LocationService,
    private readonly audit: AuditService,
    private readonly queues: QueueService,
    private readonly notifications: NotificationsService,
    @Inject(PLACE_RESIDENTS) private readonly residents: PlaceResidentsPort,
    @Inject(ACCOUNT_CONTACTS) private readonly contacts: AccountContactsPort,
    // P106e. Optional: a root without the ads module sends without advertising.
    @Optional() @Inject(EMAIL_ADS) private readonly emailAds?: EmailAdsPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async rules(actorId: string): Promise<MarketingCampaignRules> {
    const [open, limit] = await Promise.all([
      this.flagOn(actorId, undefined),
      this.config.get('marketing.campaign_limit'),
    ]);
    return {
      open,
      titleMax: MARKETING_TITLE_MAX,
      bodyMax: MARKETING_BODY_MAX,
      channels: [...MARKETING_CAMPAIGN_CHANNELS],
      limit,
    };
  }

  /** How many consenting accounts a place holds now. Counts only. */
  async preview(audience: unknown): Promise<MarketingAudiencePreview> {
    const parsed = MarketingAudienceSchema.safeParse(audience);
    if (!parsed.success) {
      throw invalidCampaign([
        { field: 'audience', code: 'invalid', message: 'Choose a country or a city.' },
      ]);
    }
    const place = await this.resolvePlace(parsed.data);
    return { place, consenting: await this.consentingIn(place, [...MARKETING_CAMPAIGN_CHANNELS]) };
  }

  async list(limit: number, offset: number): Promise<MarketingCampaignList> {
    const { rows, total } = await this.store.list(limit, offset);
    return { items: rows.map((row) => viewOf(row)), total };
  }

  async detail(id: string): Promise<MarketingCampaign> {
    const row = await this.store.findById(id);
    if (row === undefined) throw campaignMissing();
    return viewOf(row);
  }

  /* ------------------------------------------------------------------ send */

  async send(actorId: string, input: unknown, now: Date = new Date()): Promise<MarketingCampaign> {
    const parsed = MarketingCampaignRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw invalidCampaign(
        parsed.error.issues.map((issue) => ({
          field: issue.path.map(String).join('.'),
          code: issue.code,
          message: issue.message,
        })),
      );
    }
    const request = parsed.data;
    const place = await this.resolvePlace(request.audience);
    // The switch is asked for the place's country — the row's, never the
    // operator's — as official events ask theirs (P88c).
    if (!(await this.flagOn(actorId, place.country ?? undefined))) throw campaignsOff();

    const consenting = await this.consentingIn(place, request.channels);
    if (consenting === 0) throw emptyCampaignAudience();
    const limit = await this.config.get('marketing.campaign_limit');

    const row = await this.store.transaction(async (manager) => {
      await this.store.lockPlace(place.locationId, manager);
      const sent = await this.store.placeSentSince(
        place.locationId,
        windowStart(now, limit),
        manager,
      );
      const decision = broadcastThrottleDecision(sent, now, limit);
      if (!decision.allowed) throw campaignThrottled(decision.resetsAt, limit);

      const inserted = await this.store.insert(
        {
          title: request.title,
          body: request.body,
          channels: request.channels,
          placeKind: place.kind,
          placeLocationId: place.locationId,
          placeCountry: place.country,
          placeName: place.name,
          consentingAtSend: consenting,
          sentBy: actorId,
        },
        now,
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: CAMPAIGN_AUDIT_ACTION,
          entityType: CAMPAIGN_AUDIT_ENTITY,
          entityId: inserted.id,
          after: {
            title: inserted.title,
            channels: inserted.channels,
            place: { kind: place.kind, locationId: place.locationId, name: place.name },
            consentingAtSend: consenting,
          },
        },
        manager,
      );
      return inserted;
    });

    // After commit, so a rolled-back send never fans out.
    await this.queues.add<MarketingFanoutJob>(
      MARKETING_QUEUE,
      MARKETING_FANOUT_JOB,
      { campaignId: row.id, cursor: null, page: 0 },
      { idempotencyKey: marketingFanoutKey(row.id, 0) },
    );
    return viewOf(row);
  }

  /* -------------------------------------------------------------- fan-out */

  /**
   * One page: the next consenting accounts, the ones in the place, their
   * verified addresses when the campaign emails, one trigger. Idempotent — the
   * page row is recorded once and the trigger is keyed on the page.
   */
  async fanOutPage(job: MarketingFanoutJob, now: Date): Promise<FanOutResult> {
    const row = await this.store.findById(job.campaignId);
    if (row === undefined || row.status === 'sent' || row.status === 'failed') {
      return { addressed: 0, next: null };
    }
    const pageSize = await this.config.get('marketing.page_size');
    const consenting = await this.store.optedInPage(row.channels, job.cursor, pageSize);
    const inPlace = await this.residents.among(row.placeLocationId, consenting);
    const recipientIds = consenting.filter((userId) => inPlace.has(userId));
    const recipients = await this.recipientsOf(recipientIds, row.channels);

    const live = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockById(row.id, manager);
      if (locked === undefined || locked.status === 'sent' || locked.status === 'failed') {
        return false;
      }
      // Counted once: a redelivered page finds its row and adds nothing.
      await this.store.recordPage(row.id, job.page, recipients.length, now, manager);
      return true;
    });
    // Finished by another worker between the read and the lock.
    if (!live) return { addressed: 0, next: null };

    // Triggered on every live attempt, not only the first: a worker that died
    // after recording the page must still send it on the retry. The trigger's
    // key is the page, so the engine enqueues it once either way.
    const pageKey = marketingFanoutKey(row.id, job.page);
    for (const group of await this.adGroupsOf(row, pageKey, recipients)) {
      const members = new Set(group.userIds);
      // oxlint-disable-next-line no-await-in-loop -- one trigger per group, each keyed.
      await this.notifications.trigger({
        templateKey: MARKETING_CAMPAIGN_TEMPLATE_KEY,
        recipients: recipients.filter((recipient) => members.has(recipient.userId ?? '')),
        channels: [...row.channels],
        variables: { title: row.title, body: row.body, campaignId: row.id, ads: group.ads },
        idempotencyKey: group.key === NO_EMAIL_AD_GROUP ? pageKey : `${pageKey}:ads:${group.key}`,
        correlationId: row.id,
      });
    }

    const last = consenting.at(-1);
    if (consenting.length < pageSize || last === undefined) {
      await this.store.complete(row.id, 'sent', now);
      return { addressed: recipients.length, next: null };
    }
    return {
      addressed: recipients.length,
      next: { campaignId: row.id, cursor: last, page: job.page + 1 },
    };
  }

  /** A page that ran out of retries: the campaign stops, and says so. */
  async markFailed(campaignId: string, now: Date): Promise<void> {
    await this.store.complete(campaignId, 'failed', now);
  }

  /* -------------------------------------------------------------- helpers */

  /**
   * The page's recipients by the email ad units they carry (P106e). One group
   * with none when the campaign does not email or there is no ads module.
   */
  private async adGroupsOf(
    row: {
      readonly channels: readonly MarketingCampaignChannel[];
      readonly placeCountry: string | null;
    },
    pageKey: string,
    recipients: readonly NotificationRecipient[],
  ): Promise<readonly EmailAdGroup[]> {
    const userIds = recipients.flatMap((recipient) =>
      recipient.userId === undefined ? [] : [recipient.userId],
    );
    if (userIds.length === 0) return [];
    if (this.emailAds === undefined || !row.channels.includes('email')) {
      return [{ key: NO_EMAIL_AD_GROUP, userIds, ads: NO_EMAIL_ADS }];
    }
    const fill = await this.emailAds.unitsFor({
      templateKey: MARKETING_CAMPAIGN_TEMPLATE_KEY,
      sendKey: pageKey,
      userIds,
      country: row.placeCountry,
    });
    return fill.groups.filter((group) => group.userIds.length > 0);
  }

  /**
   * Each recipient by id, with the verified address and language when the
   * campaign emails. An account with no verified address still gets push and
   * inbox; its email row is logged `no_address` by the dispatcher.
   */
  private async recipientsOf(
    userIds: readonly string[],
    channels: readonly MarketingCampaignChannel[],
  ): Promise<NotificationRecipient[]> {
    if (userIds.length === 0) return [];
    if (!channels.includes('email')) return userIds.map((userId) => ({ userId }));
    const contacts = await this.contacts.verifiedContactsOf(userIds);
    return userIds.map((userId) => {
      const contact = contacts.get(userId);
      if (contact === undefined) return { userId };
      return {
        userId,
        email: contact.email,
        ...(contact.locale === null ? {} : { locale: contact.locale }),
      };
    });
  }

  /** Consenting accounts on these channels whose home is in the place. */
  private async consentingIn(
    place: MarketingPlace,
    channels: readonly MarketingCampaignChannel[],
  ): Promise<number> {
    let total = 0;
    let cursor: string | null = null;
    for (;;) {
      const page: string[] = await this.store.optedInPage(channels, cursor, SCAN_PAGE);
      if (page.length === 0) break;
      total += (await this.residents.among(place.locationId, page)).size;
      if (page.length < SCAN_PAGE) break;
      cursor = page.at(-1) ?? null;
    }
    return total;
  }

  private async resolvePlace(audience: MarketingAudience): Promise<MarketingPlace> {
    if (audience.kind === 'country') {
      const { items } = await this.locations.list({
        kind: 'country',
        parentId: null,
        limit: COUNTRY_LIST_LIMIT,
        offset: 0,
      });
      const country = items.find((item) => item.code?.toUpperCase() === audience.country);
      if (country === undefined)
        throw placeUnknown('audience.country', 'That country is not one JEIGER knows.');
      return {
        kind: 'country',
        locationId: country.id,
        country: audience.country,
        name: country.name,
      };
    }
    let city;
    try {
      city = await this.locations.get(audience.locationId);
    } catch {
      throw placeUnknown('audience.locationId', 'That city is not one JEIGER knows.');
    }
    if (city.kind !== 'city') {
      throw placeUnknown('audience.locationId', 'Choose a city; that place is not one.');
    }
    const path = await this.locations.ancestors(city.id);
    const country = path.find((node) => node.kind === 'country')?.code?.toUpperCase() ?? null;
    return { kind: 'city', locationId: city.id, country, name: city.name };
  }

  /** Every failure resolves the flag off — `FlagsService`'s own posture. */
  private async flagOn(actorId: string, country: string | undefined): Promise<boolean> {
    try {
      return await this.flags.isOn('marketing_campaigns', {
        userId: actorId,
        ...(country === undefined ? {} : { country }),
      });
    } catch (error) {
      this.logger.warn(
        `could not resolve marketing_campaigns: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }
}

function placeUnknown(field: string, message: string) {
  const error: CampaignFieldError = { field, code: 'unknown_place', message };
  return invalidCampaign([error]);
}

/** The earliest instant a window of `limit` can still contain. */
function windowStart(now: Date, limit: BroadcastWindowLimit): Date {
  return new Date(now.getTime() - limit.windowHours * 3_600_000);
}

export function viewOf(row: CampaignRow): MarketingCampaign {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    channels: [...row.channels],
    place: {
      kind: row.placeKind,
      locationId: row.placeLocationId,
      country: row.placeCountry,
      name: row.placeName,
    },
    status: row.status,
    consentingAtSend: row.consentingAtSend,
    addressed: row.addressed,
    pages: row.pageCount,
    sentBy: row.sentBy,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}
