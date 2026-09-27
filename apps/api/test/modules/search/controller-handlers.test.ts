/**
 * The handlers of `/search` and `/admin/search` called directly (P41 · P83b):
 * what each passes to its service, how a domain refusal becomes an HTTP one,
 * and every settings field written through `ConfigStore`. The decorators are
 * `controllers.test.ts`'s.
 */

import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SEARCH_RANKING_SCALES, SEARCH_ENTITY_TYPES } from '@jeiger/contracts';

import { AdminSearchController } from '../../../src/modules/search/admin-search.controller.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { SearchAnalyticsService } from '../../../src/modules/search/analytics/search-analytics.service.js';
import {
  FeaturedSlotRejectedError,
  type FeaturedSlotService,
} from '../../../src/modules/search/featured/featured-slot.service.js';
import { SearchController } from '../../../src/modules/search/search.controller.js';
import {
  SearchQueryRejectedError,
  type SearchService,
} from '../../../src/modules/search/query/search.service.js';
import type { SuggestService } from '../../../src/modules/search/query/suggest.service.js';
import {
  VoiceSearchRejectedError,
  type VoiceSearchService,
} from '../../../src/modules/search/query/voice-search.service.js';
import type { UpdateSearchSettingsDto } from '../../../src/modules/search/dto/admin-search.dto.js';
import { ACTOR, BUSINESS } from './support/fakes.js';

const PRINCIPAL = { id: ACTOR } as never;

/* ------------------------------------------------------------------ admin */

function admin(
  over: {
    config?: Partial<Record<'get' | 'set', unknown>>;
    slots?: Record<string, unknown>;
    analytics?: Record<string, unknown>;
    queue?: Record<string, unknown>;
  } = {},
) {
  const written: [string, string, unknown][] = [];
  const audits: unknown[] = [];
  const config = {
    get: async () => ({}),
    set: async (key: string, scope: string, value: unknown) => {
      written.push([key, scope, value]);
      return { before: undefined };
    },
    ...over.config,
  };
  const controller = new AdminSearchController(
    config as unknown as ConfigStore,
    (over.slots ?? {}) as unknown as FeaturedSlotService,
    (over.analytics ?? {}) as unknown as SearchAnalyticsService,
    (over.queue ?? { add: async () => ({ id: 'job-1' }) }) as unknown as QueueService,
    {
      record: async (record: unknown) => {
        audits.push(record);
      },
    } as unknown as AuditService,
  );
  return { controller, written, audits };
}

describe('AdminSearchController — settings', () => {
  it('writes every named setting at global scope, spreading each object', async () => {
    const h = admin();
    const body = {
      synonyms: ['tea, chai'],
      typoTolerance: { enabled: true },
      indexRules: { business: true },
      vector: { enabled: false, dimension: null },
      featuredSlotsMax: 3,
      openNowHorizonDays: 7,
      hybrid: { enabled: false, weights: { keyword: 1, semantic: 0 } },
      naturalLanguage: { enabled: false },
      voice: { enabled: false },
      suggestions: { minSearches: 5 },
      rankingWeights: {
        location: 0,
        interest: 0,
        date: 0,
        popularity: 0,
        quality: 0,
        sponsorship: 0,
      },
      rankingScales: { ...DEFAULT_SEARCH_RANKING_SCALES },
    } as unknown as UpdateSearchSettingsDto;
    await h.controller.updateSettings(PRINCIPAL, body);
    expect(h.written.map(([key]) => key)).toEqual([
      'search.synonyms',
      'search.typo_tolerance',
      'search.index_rules',
      'search.vector',
      'search.featured_slots_max',
      'search.open_now_horizon_days',
      'search.hybrid',
      'search.nl',
      'search.voice',
      'search.suggestions',
      'ranking.weights',
      'ranking.scales',
    ]);
    expect(h.written.every(([, scope]) => scope === 'global')).toBe(true);
    const hybrid = h.written.find(([key]) => key === 'search.hybrid')?.[2];
    expect(hybrid).toEqual({ enabled: false, weights: { keyword: 1, semantic: 0 } });
    // A copy, never the DTO instance itself.
    expect(hybrid).not.toBe((body as { hybrid: unknown }).hybrid);
  });

  it('answers the resolved settings, with the weights when they are set', async () => {
    const h = admin({ config: { get: async (key: string) => `value:${key}` } });
    const settings = await h.controller.settings();
    expect(settings).toMatchObject({
      synonyms: 'value:search.synonyms',
      naturalLanguage: 'value:search.nl',
      rankingWeights: 'value:ranking.weights',
      rankingScales: 'value:ranking.scales',
    });
  });

  it('raises a weights read that failed for any other reason', async () => {
    const h = admin({
      config: {
        get: async (key: string) => {
          if (key === 'ranking.weights') throw new Error('database down');
          return {};
        },
      },
    });
    await expect(h.controller.settings()).rejects.toThrow('database down');
  });
});

describe('AdminSearchController — featured slots', () => {
  const SLOT = { id: 'slot-1' };

  it('lists, creates, updates and deletes through the slot service', async () => {
    const calls: unknown[][] = [];
    const h = admin({
      slots: {
        list: async (...args: unknown[]) => {
          calls.push(['list', ...args]);
          return [SLOT];
        },
        create: async (...args: unknown[]) => {
          calls.push(['create', ...args]);
          return SLOT;
        },
        update: async (...args: unknown[]) => {
          calls.push(['update', ...args]);
          return SLOT;
        },
        remove: async (...args: unknown[]) => {
          calls.push(['remove', ...args]);
        },
      },
    });
    expect(await h.controller.listSlots({ entityType: 'business' } as never)).toEqual([SLOT]);
    const sparse = { entityType: 'business', entityId: BUSINESS, note: 'why' } as never;
    await h.controller.createSlot(PRINCIPAL, sparse);
    expect(calls[1]).toEqual([
      'create',
      {
        entityType: 'business',
        entityId: BUSINESS,
        query: null,
        categoryId: null,
        locationId: null,
        position: 0,
        startsAt: null,
        endsAt: null,
        note: 'why',
      },
      ACTOR,
    ]);
    const full = {
      entityType: 'product',
      entityId: BUSINESS,
      query: 'tea',
      categoryId: 'c',
      locationId: 'l',
      position: 2,
      startsAt: '2026-01-01T00:00:00.000Z',
      endsAt: '2026-02-01T00:00:00.000Z',
      note: 'n',
    } as never;
    await h.controller.updateSlot(PRINCIPAL, { slotId: 'slot-1' } as never, full);
    expect(calls[2]?.[1]).toBe('slot-1');
    expect(calls[2]?.[2]).toMatchObject({ query: 'tea', position: 2, locationId: 'l' });
    await h.controller.deleteSlot(PRINCIPAL, { slotId: 'slot-1' } as never);
    expect(calls[3]).toEqual(['remove', 'slot-1', ACTOR]);
  });

  it('answers an unknown slot as 404 and lets anything else through', async () => {
    const h = admin({
      slots: {
        remove: async () => {
          throw new FeaturedSlotRejectedError('not_found', 'No such slot.');
        },
        update: async () => {
          throw new Error('boom');
        },
      },
    });
    await expect(h.controller.deleteSlot(PRINCIPAL, { slotId: 'x' } as never)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      h.controller.updateSlot(PRINCIPAL, { slotId: 'x' } as never, {} as never),
    ).rejects.toThrow('boom');
  });
});

describe('AdminSearchController — reindex, rebuild and analytics', () => {
  it('reindexes every type when none is named, audited with its reason', async () => {
    const added: unknown[][] = [];
    const h = admin({
      queue: {
        add: async (...args: unknown[]) => {
          added.push(args);
          return {};
        },
      },
    });
    const accepted = await h.controller.reindex(PRINCIPAL, { reason: 'taxonomy rename' } as never);
    // A job with no id answers an empty one rather than "undefined".
    expect(accepted).toEqual({ jobId: '', indexes: [...SEARCH_ENTITY_TYPES] });
    expect(h.audits[0]).toMatchObject({
      entityId: SEARCH_ENTITY_TYPES.join(','),
      after: { reason: 'taxonomy rename' },
    });
  });

  it('audits a rebuild before enqueuing it', async () => {
    const h = admin();
    expect(
      await h.controller.rebuild(PRINCIPAL, { indexes: ['group'], reason: 'vector on' } as never),
    ).toEqual({ jobId: 'job-1', indexes: ['group'] });
    const all = await h.controller.rebuild(PRINCIPAL, { reason: 'synonyms' } as never);
    expect(all.indexes).toEqual([...SEARCH_ENTITY_TYPES]);
    expect(h.audits).toHaveLength(2);
    const noId = admin({ queue: { add: async () => ({}) } });
    expect((await noId.controller.rebuild(PRINCIPAL, { reason: 'x' } as never)).jobId).toBe('');
  });

  it('answers the summary for a forward range', async () => {
    const h = admin({
      analytics: { summary: async (from: string, to: string) => ({ from, to }) },
    });
    expect(
      await h.controller.searchAnalytics({ from: '2026-09-01', to: '2026-09-01' } as never),
    ).toEqual({ from: '2026-09-01', to: '2026-09-01' });
  });
});

/* ----------------------------------------------------------------- public */

function publicController(
  over: {
    search?: Record<string, unknown>;
    suggest?: Record<string, unknown>;
    voice?: Record<string, unknown>;
  } = {},
) {
  return new SearchController(
    (over.search ?? {}) as unknown as SearchService,
    (over.suggest ?? {}) as unknown as SuggestService,
    (over.voice ?? {}) as unknown as VoiceSearchService,
  );
}

describe('SearchController handlers', () => {
  it('passes the shaped query, the viewer and the region to the service', async () => {
    const seen: unknown[][] = [];
    const controller = publicController({
      search: {
        searchFromParams: async (...args: unknown[]) => {
          seen.push(args);
          return { results: [] };
        },
      },
    });
    await controller.searchAll(
      { q: 'tea', attr: ['a:b'], nl: 'true' } as never,
      {
        ip: '203.0.113.1',
        headers: { 'user-agent': 'ua' },
        geo: { country: 'GB' },
        user: { id: ACTOR },
      } as never,
    );
    const [shaped, attrs, context, nl] = seen[0] ?? [];
    expect(shaped).toEqual({ q: 'tea' });
    expect(attrs).toEqual(['a:b']);
    expect(context).toMatchObject({
      region: 'GB',
      viewer: { userId: ACTOR },
      client: { ip: '203.0.113.1', userAgent: 'ua' },
    });
    expect(nl).toBe(true);

    // Anonymous, headerless and regionless: no region key, no attributes, no NL.
    await controller.searchAll({} as never, {} as never);
    const [, attrs2, context2, nl2] = seen[1] ?? [];
    expect(attrs2).toEqual([]);
    expect(context2).not.toHaveProperty('region');
    expect(nl2).toBe(false);
  });

  it('answers a refused query as 400 and raises anything else', async () => {
    const controller = publicController({
      search: {
        searchFromParams: async (params: { q?: string }) => {
          if (params.q === 'bad') throw new SearchQueryRejectedError('bad cursor');
          throw new Error('cluster down');
        },
      },
    });
    await expect(controller.searchAll({ q: 'bad' } as never, {} as never)).rejects.toThrow(
      BadRequestException,
    );
    await expect(controller.searchAll({ q: 'x' } as never, {} as never)).rejects.toThrow(
      'cluster down',
    );
  });

  it('serves the filter panel, suggestions and trending with the request’s country', async () => {
    const controller = publicController({
      search: { filterPanel: async (categoryId?: string) => ({ categoryId }) },
      suggest: {
        suggest: async (q: string, types: unknown, country?: string) => ({ q, types, country }),
        trending: async (country?: string) => ({ country }),
      },
    });
    expect(await controller.filters({ categoryId: 'c-1' } as never)).toEqual({ categoryId: 'c-1' });
    expect(
      await controller.suggest(
        { q: 'veg', types: ['query'] } as never,
        {
          geo: { country: 'FR' },
        } as never,
      ),
    ).toEqual({ q: 'veg', types: ['query'], country: 'FR' });
    expect(await controller.trending({} as never)).toEqual({ country: undefined });
  });

  it('refuses a missing or empty recording', async () => {
    const controller = publicController();
    await expect(controller.voiceSearch(PRINCIPAL, {} as never, undefined)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      controller.voiceSearch(PRINCIPAL, {} as never, { buffer: Buffer.alloc(0) }),
    ).rejects.toThrow(BadRequestException);
  });

  it('transcribes a recording for the signed-in person, with the region when known', async () => {
    const seen: unknown[] = [];
    const controller = publicController({
      voice: {
        transcribe: async (_audio: Buffer, context: unknown) => {
          seen.push(context);
          return { transcript: 'tea' };
        },
      },
    });
    const audio = { buffer: Buffer.from([1, 2, 3]) };
    await controller.voiceSearch(PRINCIPAL, { geo: { country: 'GB' } } as never, audio);
    await controller.voiceSearch(PRINCIPAL, {} as never, audio);
    expect(seen).toEqual([{ userId: ACTOR, region: 'GB' }, { userId: ACTOR }]);
  });

  it('maps each voice refusal by reason', async () => {
    const audio = { buffer: Buffer.from([1]) };
    const cases = [
      ['too_large', PayloadTooLargeException],
      ['unsupported_audio', UnsupportedMediaTypeException],
      ['off', ServiceUnavailableException],
      ['unavailable', ServiceUnavailableException],
    ] as const;
    for (const [reason, expected] of cases) {
      const controller = publicController({
        voice: {
          transcribe: async () => {
            throw new VoiceSearchRejectedError(reason, reason);
          },
        },
      });
      // oxlint-disable-next-line no-await-in-loop -- one refusal per case.
      await expect(controller.voiceSearch(PRINCIPAL, {} as never, audio)).rejects.toThrow(expected);
    }
    const broken = publicController({
      voice: {
        transcribe: async () => {
          throw new Error('vendor');
        },
      },
    });
    await expect(broken.voiceSearch(PRINCIPAL, {} as never, audio)).rejects.toThrow('vendor');
  });
});
