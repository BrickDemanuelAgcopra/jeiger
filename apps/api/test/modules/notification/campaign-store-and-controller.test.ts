/**
 * Marketing campaigns (P90d · `NOT-1`): the store over a fake manager (what
 * each statement binds and how rows map; the SQL itself is
 * `campaigns.integration.test.ts`'s), the console's handlers, and each
 * refusal's HTTP shape.
 */

import {
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';

import { CampaignStore } from '../../../src/modules/notification/campaigns/campaign.store.js';
import { AdminCampaignsController } from '../../../src/modules/notification/campaigns/campaigns.controller.js';
import type { MarketingCampaignService } from '../../../src/modules/notification/campaigns/campaign.service.js';
import {
  campaignMissing,
  campaignThrottled,
  campaignsOff,
  emptyCampaignAudience,
  invalidCampaign,
  translateCampaignError,
} from '../../../src/modules/notification/campaigns/campaign-errors.js';

interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function harness(answers: unknown[][] = []) {
  const calls: Call[] = [];
  const query = async (sql: string, params: readonly unknown[] = []) => {
    calls.push({ sql, params });
    return answers.shift() ?? [];
  };
  const manager = { query };
  const dataSource = {
    manager,
    query,
    transaction: async <T>(work: (m: typeof manager) => Promise<T>) => work(manager),
  };
  const store = new CampaignStore(dataSource as Partial<DataSource> as DataSource);
  return { store, calls, manager: manager as never };
}

const NOW = new Date('2026-09-26T12:00:00.000Z');

const RAW = {
  id: 'c-1',
  title: 'Autumn',
  body: 'New in town',
  channels: ['email', 'inbox'],
  place_kind: 'city',
  place_location_id: 'loc-1',
  place_country: 'GB',
  place_name: 'Leeds',
  status: 'queued',
  consenting_at_send: 40,
  addressed: 0,
  page_count: 0,
  sent_by: 'admin-1',
  created_at: NOW,
  completed_at: null,
};

describe('CampaignStore', () => {
  it('pages consenters after a cursor', async () => {
    const h = harness([[{ user_id: 'u-1' }, { user_id: 'u-2' }]]);
    expect(await h.store.optedInPage(['email'], null, 2)).toEqual(['u-1', 'u-2']);
    expect(h.calls[0]?.params).toEqual([['email'], null, 2]);
  });

  it('locks a place and reads its window', async () => {
    const h = harness([[], [{ created_at: NOW }]]);
    await h.store.lockPlace('loc-1', h.manager);
    expect(h.calls[0]?.params).toEqual(['marketing-campaign:place:loc-1']);
    expect(await h.store.placeSentSince('loc-1', NOW, h.manager)).toEqual([NOW]);
  });

  it('inserts, finds, locks and lists campaigns, mapping every column', async () => {
    const h = harness([[RAW], [RAW], [], [RAW], [], [RAW], [{ total: 1 }], [], []]);
    const inserted = await h.store.insert(
      {
        title: 'Autumn',
        body: 'New in town',
        channels: ['email', 'inbox'],
        placeKind: 'city',
        placeLocationId: 'loc-1',
        placeCountry: 'GB',
        placeName: 'Leeds',
        consentingAtSend: 40,
        sentBy: 'admin-1',
      },
      NOW,
      h.manager,
    );
    expect(inserted).toEqual({
      id: 'c-1',
      title: 'Autumn',
      body: 'New in town',
      channels: ['email', 'inbox'],
      placeKind: 'city',
      placeLocationId: 'loc-1',
      placeCountry: 'GB',
      placeName: 'Leeds',
      status: 'queued',
      consentingAtSend: 40,
      addressed: 0,
      pageCount: 0,
      sentBy: 'admin-1',
      createdAt: NOW,
      completedAt: null,
    });
    expect(h.calls[0]?.params.at(-1)).toBe(NOW);

    expect((await h.store.findById('c-1'))?.id).toBe('c-1');
    expect(await h.store.findById('c-2', h.manager)).toBeUndefined();
    expect((await h.store.lockById('c-1', h.manager))?.id).toBe('c-1');
    expect(await h.store.lockById('c-2', h.manager)).toBeUndefined();

    const page = await h.store.list(10, 0);
    expect(page.total).toBe(1);
    expect(page.rows).toHaveLength(1);
    // A count that came back empty is zero.
    expect((await h.store.list(10, 10)).total).toBe(0);
  });

  it('records a page once and completes a campaign', async () => {
    const h = harness([[{ id: 'c-1' }], [], []]);
    expect(await h.store.recordPage('c-1', 0, 25, NOW, h.manager)).toBe(true);
    expect(await h.store.recordPage('c-1', 0, 25, NOW, h.manager)).toBe(false);
    expect(h.calls[0]?.params).toEqual(['c-1', 0, 25, NOW]);
    await h.store.complete('c-1', 'sent', NOW);
    expect(h.calls[2]?.params).toEqual(['c-1', 'sent', NOW]);
  });

  it('detaches an erased sender and lists what they sent', async () => {
    const h = harness([[{ id: 'c-1' }, { id: 'c-2' }], [RAW]]);
    expect(await h.store.detachSender('admin-1', h.manager)).toBe(2);
    expect(await h.store.sentBy('admin-1')).toHaveLength(1);
    expect(await h.store.transaction(async () => 'ok')).toBe('ok');
  });
});

function controller(service: Record<string, unknown>) {
  return new AdminCampaignsController(service as unknown as MarketingCampaignService);
}

describe('AdminCampaignsController', () => {
  const PRINCIPAL = { id: 'admin-1' } as never;

  it('passes a country or a city audience as a plain object', async () => {
    const seen: unknown[] = [];
    const instance = controller({
      preview: async (audience: unknown) => {
        seen.push(audience);
        return { consenting: 3 };
      },
    });
    await instance.audience({ kind: 'country', country: 'GB', locationId: undefined } as never);
    await instance.audience({ kind: 'city', locationId: 'loc-1', country: undefined } as never);
    expect(seen).toEqual([
      { kind: 'country', country: 'GB' },
      { kind: 'city', locationId: 'loc-1' },
    ]);
  });

  it('reads rules, lists with defaults and reads one campaign', async () => {
    const seen: unknown[][] = [];
    const instance = controller({
      rules: async (...args: unknown[]) => {
        seen.push(['rules', ...args]);
        return {};
      },
      list: async (...args: unknown[]) => {
        seen.push(['list', ...args]);
        return { items: [] };
      },
      detail: async () => {
        throw campaignMissing();
      },
    });
    await instance.rules(PRINCIPAL);
    await instance.list({} as never);
    await instance.list({ limit: 5, offset: 10 } as never);
    expect(seen).toEqual([
      ['rules', 'admin-1'],
      ['list', 50, 0],
      ['list', 5, 10],
    ]);
    await expect(instance.detail({ id: 'c-9' } as never)).rejects.toThrow(NotFoundException);
  });

  it('sends only the fields the service takes', async () => {
    const seen: unknown[][] = [];
    const instance = controller({
      send: async (...args: unknown[]) => {
        seen.push(args);
        return { id: 'c-1' };
      },
    });
    await instance.send(PRINCIPAL, {
      title: 'T',
      body: 'B',
      channels: ['email'],
      audience: { kind: 'country', country: 'GB' },
      extra: 'ignored',
    } as never);
    expect(seen[0]).toEqual([
      'admin-1',
      { title: 'T', body: 'B', channels: ['email'], audience: { kind: 'country', country: 'GB' } },
    ]);
  });
});

const refuse = (error: unknown) =>
  translateCampaignError(async () => {
    throw error;
  });

describe('translateCampaignError', () => {
  it('maps every refusal to its status and body', async () => {
    const off: unknown = await refuse(campaignsOff()).catch((e: unknown) => e);
    expect(off).toBeInstanceOf(ForbiddenException);
    expect((off as ForbiddenException).getResponse()).toMatchObject({ reason: 'flag' });

    const throttledOne: unknown = await refuse(
      campaignThrottled(NOW, { max: 1, windowHours: 24 }),
    ).catch((e: unknown) => e);
    expect(throttledOne).toBeInstanceOf(HttpException);
    expect((throttledOne as HttpException).getStatus()).toBe(429);
    expect((throttledOne as HttpException).getResponse()).toMatchObject({
      reason: 'throttled',
      scope: 'place',
      resetsAt: NOW.toISOString(),
      max: 1,
      message: 'This place has already had 1 campaign in 24 hours.',
    });
    const throttledMany: unknown = await refuse(
      campaignThrottled(NOW, { max: 3, windowHours: 48 }),
    ).catch((e: unknown) => e);
    expect((throttledMany as HttpException).message).toContain('3 campaigns in 48 hours');

    const invalid: unknown = await refuse(
      invalidCampaign([{ field: 'title', code: 'too_big', message: 'Long.' }]),
    ).catch((e: unknown) => e);
    expect(invalid).toBeInstanceOf(UnprocessableEntityException);
    expect((invalid as UnprocessableEntityException).getResponse()).toMatchObject({
      reason: 'invalid',
      fieldErrors: [{ field: 'title' }],
    });
    await expect(refuse(emptyCampaignAudience())).rejects.toThrow(UnprocessableEntityException);
    await expect(refuse(new Error('other'))).rejects.toThrow('other');
  });
});
