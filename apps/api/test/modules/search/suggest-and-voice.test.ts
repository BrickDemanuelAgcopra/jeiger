/**
 * Suggestions, trending, the natural-language parse and voice search
 * (`SRCH-2`; P83b · TASK-083b; ADR-092, PRD §12 q127).
 *
 * Four surfaces and one rule each that, if wrong, is wrong *quietly*:
 *
 *  - **a suggestion publishes what one person typed to another.** Both floors
 *    are asserted, and separately — a count and a scrubber catch different
 *    things and neither is sufficient.
 *  - **a panel whose sources are chrome must not fail.** A source that throws
 *    contributes nothing and the others still answer.
 *  - **an interpretation must never invent a filter.** A model's answer is
 *    resolved against what this deployment has, and an ambiguous place name is
 *    dropped rather than guessed.
 *  - **voice search is refused rather than degraded**, with the four refusals
 *    a caller can act on kept apart — and the bytes checked by their magic
 *    numbers rather than by anything the caller said about them.
 */

import { describe, expect, it, vi } from 'vitest';

import { NaturalLanguageQueryService } from '../../../src/modules/search/query/nl-query.service.js';
import { SuggestService } from '../../../src/modules/search/query/suggest.service.js';
import {
  VoiceSearchRejectedError,
  VoiceSearchService,
} from '../../../src/modules/search/query/voice-search.service.js';
import { FakeSearchConfig, searchDocument, BUSINESS, CATEGORY } from './support/fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');
const LOCATION_A = '99999999-2222-4333-8444-555555555555';
const LOCATION_B = '88888888-2222-4333-8444-555555555555';

/** A Redis that remembers nothing, so every call is a miss. */
const coldCache = () => ({
  get: vi.fn(async () => null),
  set: vi.fn(async () => 'OK' as const),
  del: vi.fn(async () => 0),
});

/* ------------------------------------------------------------ suggestions */

function buildSuggest(over: {
  completions?: (...args: never[]) => Promise<{ text: string; searches: number }[]>;
  trending?: (...args: never[]) => Promise<{ text: string; searches: number }[]>;
  categories?: (...args: never[]) => Promise<{ id: string; name: string; slug: string }[]>;
  entities?: (...args: never[]) => Promise<{
    hits: { id: string; source: Record<string, unknown> }[];
  }>;
  config?: FakeSearchConfig;
}) {
  const config = over.config ?? new FakeSearchConfig();
  return new SuggestService(
    config as never,
    {
      completions: over.completions ?? (async () => []),
      trending: over.trending ?? (async () => []),
    } as never,
    { list: over.categories ?? (async () => []) } as never,
    {
      search:
        over.entities ??
        (async () => ({
          total: 0,
          hits: [] as { id: string; source: Record<string, unknown> }[],
        })),
    } as never,
  );
}

describe('SuggestService', () => {
  it('offers a phrase a population searched for, and nothing else about it', async () => {
    const service = buildSuggest({
      completions: async () => [{ text: 'vegan brunch', searches: 42 }],
    });

    const { suggestions } = await service.suggest('veg', undefined, undefined, NOW);

    expect(suggestions).toEqual([
      { text: 'vegan brunch', kind: 'query', id: null, entityType: null },
    ]);
  });

  it('never publishes a phrase the scrubber recognises, however many people searched it', async () => {
    const service = buildSuggest({
      completions: async () => [
        { text: 'alex@example.com', searches: 900 },
        { text: 'vegan brunch', searches: 4 },
      ],
    });

    const { suggestions } = await service.suggest('ale', undefined, undefined, NOW);

    // The count floor is applied by the SQL; this is the other half, and it is
    // the half no count can do — nine hundred searches for an address does not
    // make it publishable.
    expect(suggestions.map((entry) => entry.text)).toEqual(['vegan brunch']);
  });

  it('passes the floor and the window to the query rather than filtering afterwards', async () => {
    const completions = vi.fn(async () => []);
    const config = new FakeSearchConfig();
    config.set('search.suggestions', {
      enabled: true,
      maxResults: 8,
      minPrefixLength: 3,
      minSearches: 11,
      trendingDays: 7,
      trendingMinSearches: 5,
      trendingMax: 10,
    });

    await buildSuggest({ completions, config }).suggest('veg', undefined, undefined, NOW);

    // The floor is a `HAVING`, so a phrase below it never leaves the database —
    // which is what makes it a privacy rule rather than a display rule. It
    // bounds searches rather than searchers; `isPublishableQueryText` above is
    // the half that does not depend on a count at all.
    expect(completions).toHaveBeenCalledWith('veg', expect.any(String), 11, expect.any(Number));
  });

  it('answers nothing below the configured prefix length, because every letter is a request', async () => {
    const completions = vi.fn(async () => []);

    const { suggestions } = await buildSuggest({ completions }).suggest(
      've',
      undefined,
      undefined,
      NOW,
    );

    expect(suggestions).toEqual([]);
    expect(completions).not.toHaveBeenCalled();
  });

  it('carries the id on a category so tapping one is a filter, and none on a phrase', async () => {
    const service = buildSuggest({
      categories: async () => [{ id: CATEGORY, name: 'Vegan', slug: 'vegan' }],
      completions: async () => [{ text: 'vegan brunch', searches: 42 }],
    });

    const { suggestions } = await service.suggest('veg', undefined, undefined, NOW);

    expect(suggestions).toContainEqual({
      text: 'Vegan',
      kind: 'category',
      id: CATEGORY,
      entityType: null,
    });
    expect(suggestions.find((entry) => entry.kind === 'query')?.id).toBeNull();
  });

  it('only previews documents a search would return', async () => {
    const search = vi.fn(async (_indexes: readonly string[], _body: Record<string, unknown>) => ({
      total: 1,
      hits: [{ id: BUSINESS, source: { ...searchDocument(), name: 'Vegan Corner' } }],
    }));

    await buildSuggest({ entities: search }).suggest('veg', undefined, undefined, NOW);

    // A type-ahead offering a private group would be a leak with a click
    // behind it, so it filters on `searchable` like every other read.
    const body = search.mock.calls[0]?.[1] as unknown as {
      query: { bool: { filter: unknown[] } };
    };
    expect(body.query.bool.filter).toContainEqual({ term: { searchable: true } });
  });

  it('interleaves the kinds, so forty listings do not bury every category', async () => {
    const service = buildSuggest({
      completions: async () =>
        Array.from({ length: 8 }, (_entry, i) => ({ text: `phrase ${String(i)}`, searches: 40 })),
      categories: async () => [{ id: CATEGORY, name: 'Vegan', slug: 'vegan' }],
      entities: async () => ({
        total: 8,
        hits: Array.from({ length: 8 }, (_entry, i) => ({
          id: `doc-${String(i)}`,
          source: { name: `Listing ${String(i)}`, entityType: 'business' },
        })),
      }),
    });

    const { suggestions } = await service.suggest('veg', undefined, undefined, NOW);

    expect(new Set(suggestions.map((entry) => entry.kind))).toEqual(
      new Set(['query', 'category', 'entity']),
    );
  });

  it('still answers when one source throws, because a type-ahead is chrome', async () => {
    const service = buildSuggest({
      completions: async () => {
        throw new Error('postgres is away');
      },
      categories: async () => [{ id: CATEGORY, name: 'Vegan', slug: 'vegan' }],
    });

    const { suggestions } = await service.suggest('veg', undefined, undefined, NOW);

    expect(suggestions.map((entry) => entry.kind)).toEqual(['category']);
  });

  it('answers an empty list, not an error, when the whole panel is switched off', async () => {
    const config = new FakeSearchConfig();
    config.set('search.suggestions', {
      enabled: false,
      maxResults: 8,
      minPrefixLength: 3,
      minSearches: 5,
      trendingDays: 7,
      trendingMinSearches: 5,
      trendingMax: 10,
    });

    expect(await buildSuggest({ config }).suggest('veg', undefined, undefined, NOW)).toEqual({
      suggestions: [],
    });
    expect(await buildSuggest({ config }).trending(undefined, NOW)).toMatchObject({ terms: [] });
  });

  it('reports the window its trending counts cover', async () => {
    const service = buildSuggest({
      trending: async () => [{ text: 'vegan brunch', searches: 90 }],
    });

    const trending = await service.trending(undefined, NOW);

    expect(trending).toMatchObject({ from: '2026-09-13', to: '2026-09-20' });
    expect(trending.terms).toEqual([{ text: 'vegan brunch', searches: 90 }]);
  });

  it('over-fetches trending so the scrubber cannot shrink the list below its cap', async () => {
    const trending = vi.fn(
      async (_from: string, _minSearches: number, _limit: number) =>
        [] as { text: string; searches: number }[],
    );
    await buildSuggest({ trending }).trending(undefined, NOW);

    expect(trending.mock.calls[0]?.[2]).toBeGreaterThan(10);
  });
});

/* -------------------------------------------------------- interpretation */

describe('NaturalLanguageQueryService', () => {
  function buildNl(over: {
    answer?: string;
    categories?: { id: string; name: string; slug: string }[];
    locations?: { id: string; name: string }[];
    config?: FakeSearchConfig;
    ai?: unknown;
  }) {
    const config = over.config ?? new FakeSearchConfig();
    const ai =
      over.ai === undefined
        ? {
            isEnabled: async () => true,
            run: vi.fn(async () => ({ text: over.answer ?? '{}' })),
          }
        : over.ai;

    return {
      ai,
      service: new NaturalLanguageQueryService(
        config as never,
        { list: async () => over.categories ?? [] } as never,
        { list: async () => ({ items: over.locations ?? [], total: 0 }) } as never,
        coldCache() as never,
        ai as never,
      ),
    };
  }

  it('resolves a category the taxonomy carries, by the label a model would have read', async () => {
    const { service } = buildNl({
      answer: '{"text":"pizza","categories":["Italian Restaurant"],"openNow":true}',
      categories: [{ id: CATEGORY, name: 'Italian Restaurant', slug: 'italian-restaurant' }],
    });

    expect(await service.interpret('italian near me open now', {})).toEqual({
      text: 'pizza',
      categoryIds: [CATEGORY],
      openNow: true,
      inferred: ['categoryIds', 'openNow'],
    });
  });

  it('drops a category this deployment does not carry rather than filtering by nothing', async () => {
    const { service } = buildNl({
      answer: '{"text":"sushi","categories":["Japanese"]}',
      categories: [{ id: CATEGORY, name: 'Italian Restaurant', slug: 'italian-restaurant' }],
    });

    const read = await service.interpret('japanese', {});
    expect(read?.categoryIds).toBeUndefined();
    expect(read?.inferred).toEqual([]);
  });

  it('drops an ambiguous place name rather than moving the search to the wrong one', async () => {
    const { service } = buildNl({
      answer: '{"text":"coffee","location":"London"}',
      // England and Ontario. Nothing in the phrase says which, and inferring
      // one is the silent wrongness this parse exists to avoid.
      locations: [
        { id: LOCATION_A, name: 'London' },
        { id: LOCATION_B, name: 'London' },
      ],
    });

    expect((await service.interpret('coffee in london', {}))?.locationId).toBeUndefined();
  });

  it('takes the exact name, never the first prefix match', async () => {
    const { service } = buildNl({
      answer: '{"text":"coffee","location":"Lon"}',
      locations: [{ id: LOCATION_A, name: 'London' }],
    });

    expect((await service.interpret('coffee in lon', {}))?.locationId).toBeUndefined();
  });

  it('resolves an unambiguous one', async () => {
    const { service } = buildNl({
      answer: '{"text":"coffee","location":"London"}',
      locations: [{ id: LOCATION_A, name: 'London' }],
    });

    expect((await service.interpret('coffee in london', {}))?.locationId).toBe(LOCATION_A);
  });

  it('reads the object out of a model that wrapped it in prose', async () => {
    const { service } = buildNl({
      answer: 'Sure! Here you go:\n```json\n{"text":"coffee","openNow":true}\n```',
    });

    expect(await service.interpret('coffee open now', {})).toMatchObject({ openNow: true });
  });

  it('answers null for prose with no object in it at all', async () => {
    const { service } = buildNl({ answer: 'I am not able to help with that.' });
    expect(await service.interpret('coffee', {})).toBeNull();
  });

  it('answers null when no prompt is registered, which is every fresh deployment', async () => {
    const { service } = buildNl({
      ai: {
        isEnabled: async () => true,
        run: async () => {
          throw new Error('No active prompt is registered for "search.nl_query".');
        },
      },
    });

    expect(await service.interpret('coffee', {})).toBeNull();
  });

  it('answers null when the setting is off, without asking the model', async () => {
    const config = new FakeSearchConfig();
    config.set('search.nl', { enabled: false, promptKey: 'search.nl_query', timeoutMs: 3_000 });
    const { ai, service } = buildNl({ config });

    expect(await service.interpret('coffee', {})).toBeNull();
    expect((ai as { run: ReturnType<typeof vi.fn> }).run).not.toHaveBeenCalled();
  });

  it('answers null rather than waiting when the model is slower than the bound', async () => {
    const config = new FakeSearchConfig();
    config.set('search.nl', { enabled: true, promptKey: 'search.nl_query', timeoutMs: 10 });
    const { service } = buildNl({
      config,
      ai: {
        isEnabled: async () => true,
        run: async () =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve({ text: '{"text":"coffee","openNow":true}' });
            }, 250);
          }),
      },
    });

    expect(await service.interpret('coffee', {})).toBeNull();
  });
});

/* ---------------------------------------------------------- voice search */

function buildVoice(over: { ai?: unknown; config?: FakeSearchConfig } = {}) {
  const config = over.config ?? new FakeSearchConfig();
  const ai =
    over.ai === undefined
      ? { transcribe: vi.fn(async () => ({ text: '  coffee near me ' })) }
      : over.ai;

  return {
    ai,
    service: new VoiceSearchService(
      config as never,
      { interpret: async () => null } as never,
      ai as never,
    ),
  };
}

describe('VoiceSearchService', () => {
  /**
   * A real WAV header, so `file-type` identifies it the way it would identify
   * a recording. Constructed rather than a fixture file, because what is under
   * test is that the *bytes* decide — a fixture with a name would leave room
   * for the name to be what decided.
   */
  const WAV = (() => {
    const buffer = Buffer.alloc(64);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(56, 4);
    buffer.write('WAVE', 8);
    buffer.write('fmt ', 12);
    return buffer;
  })();

  it('transcribes and trims, and tells the vendor what the bytes actually are', async () => {
    const { ai, service } = buildVoice();

    expect(await service.transcribe(WAV, { userId: BUSINESS })).toEqual({
      text: 'coffee near me',
      interpretation: null,
    });
    // The mime the *bytes* say, handed to the vendor — never one the caller
    // declared, and never one derived from a filename.
    expect((ai as { transcribe: ReturnType<typeof vi.fn> }).transcribe).toHaveBeenCalledWith(
      WAV,
      'audio/wav',
      null,
      expect.objectContaining({ userId: BUSINESS }),
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
  });

  it('refuses bytes that are not audio, whatever they were called', async () => {
    const { ai, service } = buildVoice();
    // A PNG header. Nothing about the request says so; the magic bytes do.
    const png = Buffer.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...Array.from({ length: 40 }, () => 0),
    ]);

    await expect(service.transcribe(png, { userId: BUSINESS })).rejects.toMatchObject({
      reason: 'unsupported_audio',
    });
    expect((ai as { transcribe: ReturnType<typeof vi.fn> }).transcribe).not.toHaveBeenCalled();
  });

  it('refuses a recording over the configured size, before paying for it', async () => {
    const config = new FakeSearchConfig();
    config.set('search.voice', {
      enabled: true,
      maxBytes: 8,
      timeoutMs: 15_000,
      language: null,
    });
    const { ai, service } = buildVoice({ config });

    await expect(service.transcribe(WAV, { userId: BUSINESS })).rejects.toMatchObject({
      reason: 'too_large',
    });
    expect((ai as { transcribe: ReturnType<typeof vi.fn> }).transcribe).not.toHaveBeenCalled();
  });

  it('refuses with `off` when the setting says so, which is a different remedy', async () => {
    const config = new FakeSearchConfig();
    config.set('search.voice', {
      enabled: false,
      maxBytes: 10_000_000,
      timeoutMs: 15_000,
      language: null,
    });

    await expect(
      buildVoice({ config }).service.transcribe(WAV, { userId: BUSINESS }),
    ).rejects.toMatchObject({ reason: 'off' });
  });

  it('refuses with `unavailable` when no engine is wired', async () => {
    await expect(
      buildVoice({ ai: null }).service.transcribe(WAV, { userId: BUSINESS }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('never puts the vendor’s message in the refusal, because it can carry what was said', async () => {
    const { service } = buildVoice({
      ai: {
        transcribe: async () => {
          throw new Error('transcription of "my address is 12 Elm Street" failed');
        },
      },
    });

    const failure = await service
      .transcribe(WAV, { userId: BUSINESS })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(VoiceSearchRejectedError);
    expect((failure as Error).message).not.toContain('Elm Street');
  });

  it('passes the configured language hint only when there is one', async () => {
    const config = new FakeSearchConfig();
    config.set('search.voice', {
      enabled: true,
      maxBytes: 10_000_000,
      timeoutMs: 15_000,
      language: 'en-GB',
    });
    const { ai, service } = buildVoice({ config });

    await service.transcribe(WAV, { userId: BUSINESS });
    expect(
      (ai as { transcribe: ReturnType<typeof vi.fn> }).transcribe.mock.calls[0]?.[4],
    ).toMatchObject({ language: 'en-GB' });

    const { ai: silent, service: noHint } = buildVoice();
    await noHint.transcribe(WAV, { userId: BUSINESS });
    expect(
      Object.hasOwn(
        (silent as { transcribe: ReturnType<typeof vi.fn> }).transcribe.mock.calls[0]?.[4] ?? {},
        'language',
      ),
    ).toBe(false);
  });

  it('does not interpret silence', async () => {
    const interpret = vi.fn(async () => null);
    const config = new FakeSearchConfig();
    const service = new VoiceSearchService(
      config as never,
      { interpret } as never,
      { transcribe: async () => ({ text: '   ' }) } as never,
    );

    expect(await service.transcribe(WAV, { userId: BUSINESS })).toEqual({
      text: '',
      interpretation: null,
    });
    expect(interpret).not.toHaveBeenCalled();
  });
});
