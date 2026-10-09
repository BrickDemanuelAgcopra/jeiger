/**
 * Platform campaigns (P90d · TASK-090d; PRD §12 q731). The service over fakes:
 * the switch, the shape, the place, the consenting count, the per-place
 * window, and a fan-out that hands the engine only consenting accounts in the
 * place — with a verified address only when the campaign emails. The SQL is
 * `campaigns.integration.test.ts`'s.
 */

import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnprocessableEntityException,
} from '@nestjs/common';
import { NO_EMAIL_ADS, type MarketingCampaignChannel } from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AccountContactsPort } from '../../../src/modules/identity/account/account-contacts.port.js';
import type { PlaceResidentsPort } from '../../../src/modules/profile/discovery/place-residents.port.js';
import { translateCampaignError } from '../../../src/modules/notification/campaigns/campaign-errors.js';
import { MarketingCampaignService } from '../../../src/modules/notification/campaigns/campaign.service.js';
import type {
  CampaignRow,
  CampaignStore,
  NewCampaign,
} from '../../../src/modules/notification/campaigns/campaign.store.js';
import type { NotificationTrigger } from '../../../src/modules/notification/notification.types.js';
import type {
  EmailAdFillRequest,
  EmailAdsPort,
} from '../../../src/modules/ads/email/email-ads.port.js';

const NOW = new Date('2026-09-26T12:00:00.000Z');
const HOUR = 3_600_000;
const OPERATOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GB = '11111111-1111-4111-8111-111111111111';
const LEEDS = '22222222-2222-4222-8222-222222222222';
const WEST_YORKSHIRE = '33333333-3333-4333-8333-333333333333';

function account(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/* ------------------------------------------------------------------ fakes */

class FakeStore {
  readonly rows = new Map<string, CampaignRow>();
  readonly pages = new Set<string>();
  /** Opted-in accounts and the channels they left on. */
  consent = new Map<string, readonly MarketingCampaignChannel[]>();
  transactions = 0;
  private nextId = 1;

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    this.transactions += 1;
    return work(undefined as never);
  }
  async optedInPage(
    channels: readonly MarketingCampaignChannel[],
    cursor: string | null,
    limit: number,
  ): Promise<string[]> {
    return [...this.consent.entries()]
      .filter(([, on]) => on.some((channel) => channels.includes(channel)))
      .map(([userId]) => userId)
      .toSorted()
      .filter((userId) => cursor === null || userId > cursor)
      .slice(0, limit);
  }
  async lockPlace(): Promise<void> {}
  async placeSentSince(locationId: string, since: Date): Promise<Date[]> {
    return [...this.rows.values()]
      .filter((row) => row.placeLocationId === locationId && row.createdAt > since)
      .map((row) => row.createdAt);
  }
  async insert(campaign: NewCampaign, now: Date): Promise<CampaignRow> {
    const id = `cccccccc-cccc-4ccc-8ccc-${String(this.nextId++).padStart(12, '0')}`;
    const row: CampaignRow = {
      id,
      ...campaign,
      channels: [...campaign.channels],
      status: 'queued',
      addressed: 0,
      pageCount: 0,
      sentBy: campaign.sentBy,
      createdAt: now,
      completedAt: null,
    };
    this.rows.set(id, row);
    return row;
  }
  async findById(id: string): Promise<CampaignRow | undefined> {
    return this.rows.get(id);
  }
  async lockById(id: string): Promise<CampaignRow | undefined> {
    return this.rows.get(id);
  }
  async list(): Promise<{ rows: CampaignRow[]; total: number }> {
    return { rows: [...this.rows.values()], total: this.rows.size };
  }
  async recordPage(id: string, page: number, addressed: number): Promise<boolean> {
    const key = `${id}:${String(page)}`;
    if (this.pages.has(key)) return false;
    this.pages.add(key);
    const row = this.rows.get(id);
    if (row !== undefined) {
      this.rows.set(id, {
        ...row,
        addressed: row.addressed + addressed,
        pageCount: row.pageCount + 1,
        status: row.status === 'queued' ? 'sending' : row.status,
      });
    }
    return true;
  }
  async complete(id: string, status: 'sent' | 'failed', now: Date): Promise<void> {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, status, completedAt: now });
  }
}

const CONFIG: Record<string, unknown> = {
  'marketing.campaign_limit': { max: 1, windowHours: 24 },
  'marketing.page_size': 2,
};

class Recorder {
  readonly audits: unknown[] = [];
  readonly jobs: { name: string; data: unknown; key: string | undefined }[] = [];
  readonly triggers: NotificationTrigger[] = [];
  /** Which transaction number each audit was written in. */
  flagOn = true;
  flagCountries: (string | undefined)[] = [];
}

/** Who lives where: an account's place and every place above it. */
const HOMES = new Map<string, readonly string[]>();

function build(
  store: FakeStore,
  recorder: Recorder,
  emailAds?: EmailAdsPort,
): MarketingCampaignService {
  const residents: PlaceResidentsPort = {
    among: async (placeId, userIds) =>
      new Set(userIds.filter((userId) => (HOMES.get(userId) ?? []).includes(placeId))),
  };
  const contacts: AccountContactsPort = {
    verifiedContactsOf: async (userIds) =>
      new Map(
        userIds
          // Odd accounts have a verified address; even ones do not.
          .filter((userId) => Number(userId.slice(-1)) % 2 === 1)
          .map((userId) => [userId, { email: `${userId}@example.test`, locale: 'en-GB' }]),
      ),
  };
  const locations = {
    list: async () => ({
      items: [{ id: GB, kind: 'country', code: 'GB', name: 'United Kingdom' }],
      total: 1,
    }),
    get: async (id: string) => {
      if (id === LEEDS) return { id, kind: 'city', name: 'Leeds', code: null };
      if (id === WEST_YORKSHIRE) return { id, kind: 'county', name: 'West Yorkshire', code: null };
      throw new Error('not found');
    },
    ancestors: async () => [
      { id: LEEDS, kind: 'city', code: null },
      { id: GB, kind: 'country', code: 'gb' },
    ],
  };
  return new MarketingCampaignService(
    store as unknown as CampaignStore,
    { get: async (key: string) => CONFIG[key] } as never,
    {
      isOn: async (_key: string, context: { country?: string }) => {
        recorder.flagCountries.push(context.country);
        return recorder.flagOn;
      },
    } as never,
    locations as never,
    {
      record: async (entry: unknown) => {
        recorder.audits.push({ entry, inTransaction: store.transactions });
      },
    } as never,
    {
      add: async (
        _queue: string,
        name: string,
        data: unknown,
        options?: { idempotencyKey?: string },
      ) => {
        recorder.jobs.push({ name, data, key: options?.idempotencyKey });
      },
    } as never,
    {
      trigger: async (trigger: NotificationTrigger) => {
        recorder.triggers.push(trigger);
        return { notificationId: 'n', enqueued: trigger.recipients.length };
      },
    } as never,
    residents,
    contacts,
    emailAds,
  );
}

const REQUEST = {
  title: 'Spring in the city',
  body: 'Forty new places opened this month.',
  channels: ['email', 'push'] as MarketingCampaignChannel[],
  audience: { kind: 'country', country: 'GB' },
};

async function refusal(run: () => Promise<unknown>): Promise<HttpException> {
  try {
    await translateCampaignError(run);
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('MarketingCampaignService', () => {
  let store: FakeStore;
  let recorder: Recorder;
  let service: MarketingCampaignService;

  beforeEach(() => {
    store = new FakeStore();
    recorder = new Recorder();
    service = build(store, recorder);
    HOMES.clear();
    // 1–3 live in Leeds, 4 in West Yorkshire outside Leeds, 5 abroad.
    for (const n of [1, 2, 3]) HOMES.set(account(n), [LEEDS, WEST_YORKSHIRE, GB]);
    HOMES.set(account(4), [WEST_YORKSHIRE, GB]);
    HOMES.set(account(5), []);
    // Everybody but 3 opted in; 6 opted in but has no home.
    for (const n of [1, 2, 4, 5, 6]) store.consent.set(account(n), ['email', 'push', 'inbox']);
  });

  describe('send', () => {
    it('refuses while the switch is off for the place, and writes nothing', async () => {
      recorder.flagOn = false;
      const error = await refusal(async () => service.send(OPERATOR, REQUEST, NOW));
      expect(error).toBeInstanceOf(ForbiddenException);
      expect(error.getResponse()).toMatchObject({ reason: 'flag' });
      // Asked for the place's country, not the operator's.
      expect(recorder.flagCountries).toEqual(['GB']);
      expect(store.rows.size).toBe(0);
    });

    it('refuses an SMS campaign and an unknown place with field errors', async () => {
      const sms = await refusal(async () =>
        service.send(OPERATOR, { ...REQUEST, channels: ['sms'] }, NOW),
      );
      expect(sms).toBeInstanceOf(UnprocessableEntityException);
      expect(sms.getResponse()).toMatchObject({
        reason: 'invalid',
        fieldErrors: [expect.objectContaining({ field: 'channels.0' })],
      });
      const county = await refusal(async () =>
        service.send(
          OPERATOR,
          { ...REQUEST, audience: { kind: 'city', locationId: WEST_YORKSHIRE } },
          NOW,
        ),
      );
      expect(county.getResponse()).toMatchObject({
        fieldErrors: [expect.objectContaining({ field: 'audience.locationId' })],
      });
    });

    it('refuses a place where nobody has opted in', async () => {
      store.consent.clear();
      const error = await refusal(async () => service.send(OPERATOR, REQUEST, NOW));
      expect(error.getResponse()).toMatchObject({ reason: 'empty_audience' });
    });

    it('counts the consenting accounts in the place, audits in the transaction and enqueues after it', async () => {
      const campaign = await service.send(
        OPERATOR,
        { ...REQUEST, audience: { kind: 'city', locationId: LEEDS } },
        NOW,
      );
      // 1 and 2: in Leeds and opted in. 3 is in Leeds and did not; 4 is outside Leeds.
      expect(campaign.consentingAtSend).toBe(2);
      expect(campaign.place).toEqual({
        kind: 'city',
        locationId: LEEDS,
        country: 'GB',
        name: 'Leeds',
      });
      expect(recorder.audits).toEqual([
        {
          entry: expect.objectContaining({ actorId: OPERATOR, entityId: campaign.id }),
          inTransaction: 1,
        },
      ]);
      expect(recorder.jobs).toEqual([
        {
          name: 'campaign-fanout',
          data: { campaignId: campaign.id, cursor: null, page: 0 },
          key: `campaign:${campaign.id}:page:0`,
        },
      ]);
    });

    it('holds one place to its window and says when it reopens', async () => {
      await service.send(OPERATOR, REQUEST, NOW);
      const error = await refusal(async () =>
        service.send(OPERATOR, REQUEST, new Date(NOW.getTime() + HOUR)),
      );
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.getResponse()).toMatchObject({
        reason: 'throttled',
        resetsAt: new Date(NOW.getTime() + 24 * HOUR).toISOString(),
      });
      // Another place is its own window.
      await expect(
        service.send(OPERATOR, { ...REQUEST, audience: { kind: 'city', locationId: LEEDS } }, NOW),
      ).resolves.toMatchObject({ status: 'queued' });
    });
  });

  describe('fanOutPage', () => {
    it('hands the engine only consenting accounts in the place, with a verified address when it emails', async () => {
      const campaign = await service.send(OPERATOR, REQUEST, NOW);
      // Page size 2 over the consenting 1, 2, 4, 5, 6 (sorted).
      const first = await service.fanOutPage(
        { campaignId: campaign.id, cursor: null, page: 0 },
        NOW,
      );
      expect(first.next).toEqual({ campaignId: campaign.id, cursor: account(2), page: 1 });
      const second = await service.fanOutPage(first.next!, NOW);
      const third = await service.fanOutPage(second.next!, NOW);
      expect(third.next).toBeNull();

      const recipients = recorder.triggers.flatMap((trigger) => trigger.recipients);
      // 5 lives abroad and 6 has no home: neither is in the United Kingdom.
      expect(recipients.map((recipient) => recipient.userId)).toEqual([
        account(1),
        account(2),
        account(4),
      ]);
      // An odd account has a verified address; an even one is push and inbox only.
      expect(recipients[0]).toEqual({
        userId: account(1),
        email: `${account(1)}@example.test`,
        locale: 'en-GB',
      });
      expect(recipients[1]).toEqual({ userId: account(2) });
      for (const trigger of recorder.triggers) {
        expect(trigger.templateKey).toBe('marketing.campaign');
        expect(trigger.channels).toEqual(['email', 'push']);
      }
      expect(recorder.triggers.map((trigger) => trigger.idempotencyKey)).toEqual([
        `campaign:${campaign.id}:page:0`,
        `campaign:${campaign.id}:page:1`,
      ]);
      expect(store.rows.get(campaign.id)).toMatchObject({
        status: 'sent',
        addressed: 3,
        pageCount: 3,
      });
    });

    it('asks identity for nothing when the campaign does not email', async () => {
      const campaign = await service.send(OPERATOR, { ...REQUEST, channels: ['push'] }, NOW);
      await service.fanOutPage({ campaignId: campaign.id, cursor: null, page: 0 }, NOW);
      expect(recorder.triggers[0]?.recipients).toEqual([
        { userId: account(1) },
        { userId: account(2) },
      ]);
    });

    it('counts a redelivered page once and still triggers it, under the same key', async () => {
      const campaign = await service.send(OPERATOR, REQUEST, NOW);
      const job = { campaignId: campaign.id, cursor: null, page: 0 };
      await service.fanOutPage(job, NOW);
      await service.fanOutPage(job, NOW);
      expect(store.rows.get(campaign.id)).toMatchObject({ addressed: 2, pageCount: 1 });
      expect(recorder.triggers.map((trigger) => trigger.idempotencyKey)).toEqual([
        `campaign:${campaign.id}:page:0`,
        `campaign:${campaign.id}:page:0`,
      ]);
    });

    // P106e · email ads: one trigger per group the fill answers.
    it('hands an emailing page’s groups their own `ads` and their own keys', async () => {
      const asked: EmailAdFillRequest[] = [];
      const unit = {
        shown: true as const,
        headline: 'Fresh bread',
        body: '',
        cta: 'learn_more' as const,
        url: 'https://jeiger.com/products/p?eac=t',
      };
      const emailAds: EmailAdsPort = {
        unitsFor: async (request) => {
          asked.push(request);
          return {
            groups: [
              { key: 'none', userIds: [account(2)], ads: NO_EMAIL_ADS },
              { key: 'b1.-', userIds: [account(1)], ads: { top: unit, bottom: { shown: false } } },
            ],
          };
        },
      };
      service = build(store, recorder, emailAds);
      const campaign = await service.send(OPERATOR, REQUEST, NOW);
      await service.fanOutPage({ campaignId: campaign.id, cursor: null, page: 0 }, NOW);

      expect(asked).toEqual([
        {
          templateKey: 'marketing.campaign',
          sendKey: `campaign:${campaign.id}:page:0`,
          userIds: [account(1), account(2)],
          country: 'GB',
        },
      ]);
      expect(
        recorder.triggers.map((trigger) => ({
          key: trigger.idempotencyKey,
          to: trigger.recipients.map((recipient) => recipient.userId),
          ads: trigger.variables?.['ads'],
        })),
      ).toEqual([
        { key: `campaign:${campaign.id}:page:0`, to: [account(2)], ads: NO_EMAIL_ADS },
        {
          key: `campaign:${campaign.id}:page:0:ads:b1.-`,
          to: [account(1)],
          ads: { top: unit, bottom: { shown: false } },
        },
      ]);
    });

    it('asks for no ads when the campaign does not email, and sends `ads` empty', async () => {
      let asked = 0;
      service = build(store, recorder, {
        unitsFor: async () => {
          asked += 1;
          return { groups: [] };
        },
      });
      const campaign = await service.send(OPERATOR, { ...REQUEST, channels: ['push'] }, NOW);
      await service.fanOutPage({ campaignId: campaign.id, cursor: null, page: 0 }, NOW);
      expect(asked).toBe(0);
      expect(recorder.triggers).toHaveLength(1);
      expect(recorder.triggers[0]?.variables?.['ads']).toEqual(NO_EMAIL_ADS);
      expect(recorder.triggers[0]?.idempotencyKey).toBe(`campaign:${campaign.id}:page:0`);
    });

    it('sends every page with empty `ads` when no ads module is composed', async () => {
      const campaign = await service.send(OPERATOR, REQUEST, NOW);
      await service.fanOutPage({ campaignId: campaign.id, cursor: null, page: 0 }, NOW);
      expect(recorder.triggers).toHaveLength(1);
      expect(recorder.triggers[0]?.variables).toEqual({
        title: REQUEST.title,
        body: REQUEST.body,
        campaignId: campaign.id,
        ads: NO_EMAIL_ADS,
      });
    });

    it('does nothing for a campaign that already finished', async () => {
      const campaign = await service.send(OPERATOR, REQUEST, NOW);
      await service.markFailed(campaign.id, NOW);
      const result = await service.fanOutPage(
        { campaignId: campaign.id, cursor: null, page: 0 },
        NOW,
      );
      expect(result).toEqual({ addressed: 0, next: null });
      expect(recorder.triggers).toEqual([]);
    });
  });

  it('previews a place as a count, never a list', async () => {
    const preview = await service.preview({ kind: 'city', locationId: LEEDS });
    expect(preview).toEqual({
      place: { kind: 'city', locationId: LEEDS, country: 'GB', name: 'Leeds' },
      consenting: 2,
    });
  });
  it('answers the composer rules with the flag and the configured window', async () => {
    expect(await service.rules(OPERATOR)).toMatchObject({
      open: true,
      limit: { max: 1, windowHours: 24 },
    });
    recorder.flagOn = false;
    expect((await service.rules(OPERATOR)).open).toBe(false);
  });

  it('lists campaigns and reads one, 404 for an unknown id', async () => {
    for (const n of [1, 3]) store.consent.set(account(n), ['email']);
    const sent = await service.send(OPERATOR, REQUEST, NOW);
    const listed = await service.list(10, 0);
    expect(listed.total).toBe(1);
    expect(listed.items[0]?.id).toBe(sent.id);
    expect((await service.detail(sent.id)).id).toBe(sent.id);
    const missing = await refusal(() => service.detail('cccccccc-cccc-4ccc-8ccc-999999999999'));
    expect(missing.getStatus()).toBe(404);
  });

  it('refuses a preview whose audience is not a place', async () => {
    const refused = await refusal(() => service.preview({ kind: 'planet' }));
    expect(refused.getStatus()).toBe(422);
  });
});
