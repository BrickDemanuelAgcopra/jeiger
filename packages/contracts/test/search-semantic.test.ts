/**
 * `SRCH-2`'s four rules (P83b · TASK-083b; ADR-092).
 *
 * Three of them exist because a wrong answer here is *silent*, and each test
 * below is aimed at that silence rather than at the happy path:
 *
 *  - the **weights** must sum to one or OpenSearch refuses every search with a
 *    400 — so the schema has to refuse the save, and the array has to come out
 *    in the order the sub-queries are sent (a swap is not an error, it is the
 *    administrator's setting applied backwards);
 *  - the **embedded text** must be one definition, because a second one makes
 *    every fingerprint miss and re-embeds the corpus on every run — a bill, not
 *    a failure;
 *  - the **interpretation** must drop what the platform does not have, because
 *    an invented filter renders exactly like a chosen one;
 *  - a **publishable phrase** must never be one somebody's address.
 *
 * `readSearchInterpretation` is swept with `fast-check` over arbitrary slugs
 * rather than tabulated, because the property that matters — *nothing survives
 * that the catalogue did not contain* — is a statement about every input, and a
 * table only ever contains the cases whoever wrote it thought of.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  EMBEDDING_TEXT_MAX_CHARS,
  HYBRID_COMBINATIONS,
  HYBRID_NORMALIZATIONS,
  HYBRID_WEIGHT_TOLERANCE,
  embeddingFingerprintOf,
  embeddingTextOf,
  hybridNormalizationWeights,
  hybridUsesVector,
  isPublishableQueryText,
  mergeInterpretation,
  readSearchInterpretation,
  SearchHybridSchema,
  SearchInterpretationSchema,
  SearchNaturalLanguageSchema,
  SearchSuggestionsSettingsSchema,
  SearchVoiceSchema,
  type SearchInterpretationCatalogue,
} from '../src/index.js';

const hybrid = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  normalization: 'min_max',
  combination: 'arithmetic_mean',
  weights: { keyword: 0.7, semantic: 0.3 },
  knnK: 100,
  paginationDepth: 200,
  minQueryLength: 3,
  ...over,
});

const CAT_ITALIAN = '11111111-1111-4111-8111-111111111111';
const CAT_COFFEE = '22222222-2222-4222-8222-222222222222';
const LOC_LONDON = '33333333-3333-4333-8333-333333333333';

const catalogue: SearchInterpretationCatalogue = {
  categorySlugs: new Map([
    ['italian restaurant', CAT_ITALIAN],
    ['coffee', CAT_COFFEE],
  ]),
  locationNames: new Map([['london', LOC_LONDON]]),
};

/* ------------------------------------------------------------------ blend */

describe('SearchHybridSchema', () => {
  it('accepts a blend whose weights make one', () => {
    expect(SearchHybridSchema.safeParse(hybrid()).success).toBe(true);
  });

  it('refuses weights that do not, because the cluster refuses every search for them', () => {
    const parsed = SearchHybridSchema.safeParse(
      hybrid({ weights: { keyword: 0.7, semantic: 0.5 } }),
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['weights']);
  });

  it('allows the slack the cluster itself allows, and nothing a console would notice', () => {
    // The cluster compares the sum against 1.0 with its own tolerance, so a
    // pair it would accept must not be refused here — a save that succeeded
    // and a search that 400s is the worst of both. A tenth of a percent is a
    // slider somebody dragged, and it is refused.
    const nearly = { keyword: 0.7 + HYBRID_WEIGHT_TOLERANCE / 2, semantic: 0.3 };
    expect(SearchHybridSchema.safeParse(hybrid({ weights: nearly })).success).toBe(true);
    const off = { keyword: 0.701, semantic: 0.3 };
    expect(SearchHybridSchema.safeParse(hybrid({ weights: off })).success).toBe(false);
  });

  it('refuses paging deeper than the vector half reaches', () => {
    const parsed = SearchHybridSchema.safeParse(hybrid({ knnK: 500, paginationDepth: 100 }));
    expect(parsed.success).toBe(false);
  });

  it('names only techniques the cluster has', () => {
    expect([...HYBRID_NORMALIZATIONS]).toEqual(['min_max', 'l2', 'z_score']);
    expect([...HYBRID_COMBINATIONS]).toEqual([
      'arithmetic_mean',
      'geometric_mean',
      'harmonic_mean',
    ]);
  });
});

describe('hybridNormalizationWeights', () => {
  it('puts the keyword weight first, which is the order the sub-queries are sent in', () => {
    const parsed = SearchHybridSchema.parse(hybrid({ weights: { keyword: 0.9, semantic: 0.1 } }));
    expect(hybridNormalizationWeights(parsed)).toEqual([0.9, 0.1]);
  });
});

describe('hybridUsesVector', () => {
  it('is false when the feature is off', () => {
    expect(hybridUsesVector(SearchHybridSchema.parse(hybrid({ enabled: false })))).toBe(false);
  });

  it('is false when the semantic weight is zero, so no embedding is bought for a multiply by zero', () => {
    const parsed = SearchHybridSchema.parse(hybrid({ weights: { keyword: 1, semantic: 0 } }));
    expect(hybridUsesVector(parsed)).toBe(false);
  });

  it('is true for an ordinary blend', () => {
    expect(hybridUsesVector(SearchHybridSchema.parse(hybrid()))).toBe(true);
  });
});

/* -------------------------------------------------------- embedded text */

describe('embeddingTextOf', () => {
  it('reads as a description of the thing, in one order', () => {
    expect(
      embeddingTextOf({
        name: 'Nonna',
        categoryLabels: ['Italian', 'Restaurant'],
        tags: ['pasta'],
        city: 'London',
        keywords: ['trattoria'],
        description: 'Family-run since 1974.',
      }),
    ).toBe('Nonna\nItalian, Restaurant\npasta\nLondon\ntrattoria\nFamily-run since 1974.');
  });

  it('drops an absent field rather than embedding a blank line for it', () => {
    expect(embeddingTextOf({ name: 'Nonna', description: 'Pasta.' })).toBe('Nonna\nPasta.');
    expect(embeddingTextOf({ name: '  ', tags: [] })).toBe('');
  });

  it('is bounded, so one listing cannot cost forty times its neighbour', () => {
    const text = embeddingTextOf({ name: 'a', description: 'b'.repeat(50_000) });
    expect(text.length).toBe(EMBEDDING_TEXT_MAX_CHARS);
  });

  it('is stable: the same document embeds to the same string', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (name, description) => {
        expect(embeddingTextOf({ name, description })).toBe(
          embeddingTextOf({ name, description }),
        );
      }),
    );
  });
});

/** A stand-in digest that keeps the separator visible, so a forged split shows. */
const digest = (input: string) => `sha:${String(input.length)}:${input.replaceAll('\u0000', '|')}`;

describe('embeddingFingerprintOf', () => {
  it('changes when the model changes, even though the text did not', () => {
    const a = embeddingFingerprintOf('Nonna', 'model-a', 1536, digest);
    const b = embeddingFingerprintOf('Nonna', 'model-b', 1536, digest);
    expect(a).not.toBe(b);
  });

  it('changes when the dimension changes', () => {
    expect(embeddingFingerprintOf('Nonna', 'm', 1536, digest)).not.toBe(
      embeddingFingerprintOf('Nonna', 'm', 768, digest),
    );
  });

  it('cannot be forged by moving the boundary between the parts', () => {
    // The separator is NUL, which no model name or document text contains, so
    // ("ab", "c") and ("a", "bc") are different inputs rather than one.
    expect(embeddingFingerprintOf('c', 'ab', 8, digest)).not.toBe(
      embeddingFingerprintOf('bc', 'a', 8, digest),
    );
  });
});

/* ------------------------------------------------------- interpretation */

describe('readSearchInterpretation', () => {
  it('resolves what the catalogue has and names it in `inferred`', () => {
    const read = readSearchInterpretation(
      {
        text: 'pizza',
        categories: ['Italian Restaurant'],
        location: 'London',
        openNow: true,
        priceLevels: [1, 2],
      },
      catalogue,
    );

    expect(read).toEqual({
      text: 'pizza',
      categoryIds: [CAT_ITALIAN],
      locationId: LOC_LONDON,
      openNow: true,
      priceLevels: [1, 2],
      inferred: ['categoryIds', 'locationId', 'openNow', 'priceLevels'],
    });
  });

  it('drops a category the taxonomy does not carry rather than filtering by nothing', () => {
    const read = readSearchInterpretation(
      { text: 'sushi', categories: ['japanese', 'coffee'] },
      catalogue,
    );
    expect(read?.categoryIds).toEqual([CAT_COFFEE]);
    expect(read?.inferred).toEqual(['categoryIds']);
  });

  it('keeps nothing the catalogue did not contain, for any slug at all', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 6 }), (slugs) => {
        const read = readSearchInterpretation({ text: 'x', categories: slugs }, catalogue);
        for (const id of read?.categoryIds ?? []) {
          expect([...catalogue.categorySlugs.values()]).toContain(id);
        }
      }),
    );
  });

  it('refuses a value outside a closed list instead of passing it to the query', () => {
    const read = readSearchInterpretation(
      { text: 'x', types: ['business', 'spaceship'], formats: ['telepathy'], timesOfDay: ['dawn'] },
      catalogue,
    );
    expect(read?.types).toEqual(['business']);
    expect(read?.formats).toBeUndefined();
    expect(read?.timesOfDay).toBeUndefined();
  });

  it('is null for prose, for a missing text and for a shape this build does not know', () => {
    expect(readSearchInterpretation('Sure! Here are some filters:', catalogue)).toBeNull();
    expect(readSearchInterpretation({ categories: ['coffee'] }, catalogue)).toBeNull();
    expect(readSearchInterpretation(null, catalogue)).toBeNull();
    expect(readSearchInterpretation([{ text: 'x' }], catalogue)).toBeNull();
  });

  it('is null when nothing was understood and nothing is left to search on', () => {
    expect(readSearchInterpretation({ text: '   ', categories: ['martian'] }, catalogue)).toBeNull();
  });

  it('is an interpretation when the phrase was all filters and no words', () => {
    const read = readSearchInterpretation({ text: '', openNow: true }, catalogue);
    expect(read).toEqual({ text: '', openNow: true, inferred: ['openNow'] });
  });

  it('never throws, whatever a model answers', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        expect(() => readSearchInterpretation(raw, catalogue)).not.toThrow();
      }),
    );
  });

  it('produces only values the wire schema accepts', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const read = readSearchInterpretation(raw, catalogue);
        if (read !== null) expect(SearchInterpretationSchema.safeParse(read).success).toBe(true);
      }),
    );
  });
});

describe('mergeInterpretation', () => {
  const read = SearchInterpretationSchema.parse({
    text: 'pizza',
    categoryIds: [CAT_ITALIAN],
    openNow: true,
    inferred: ['categoryIds', 'openNow'],
  });

  it('fills only what the caller left silent', () => {
    expect(mergeInterpretation({ q: 'italian near me', types: ['business'] }, read)).toEqual({
      q: 'pizza',
      types: ['business'],
      categoryIds: [CAT_ITALIAN],
      openNow: true,
    });
  });

  it('never overrides a filter the reader chose', () => {
    const merged = mergeInterpretation({ q: 'x', categoryIds: [CAT_COFFEE] }, read);
    expect(merged['categoryIds']).toEqual([CAT_COFFEE]);
  });

  it('replaces the phrase with the residual, so "near" and "open" stop scoring documents', () => {
    expect(mergeInterpretation({ q: 'italian open now' }, read)['q']).toBe('pizza');
  });

  it('removes the text entirely when the phrase was all filters', () => {
    const allFilters = SearchInterpretationSchema.parse({
      text: '',
      openNow: true,
      inferred: ['openNow'],
    });
    expect(Object.hasOwn(mergeInterpretation({ q: 'open now' }, allFilters), 'q')).toBe(false);
  });

  it('is idempotent, so re-running a page cannot drift', () => {
    const once = mergeInterpretation({ q: 'italian open now' }, read);
    expect(mergeInterpretation(once, read)).toEqual(once);
  });
});

/* --------------------------------------------------- publishable phrases */

describe('isPublishableQueryText', () => {
  it('publishes an ordinary search', () => {
    expect(isPublishableQueryText('vegan brunch')).toBe(true);
  });

  it('refuses a phrase carrying something the scrubber recognises as personal', () => {
    expect(isPublishableQueryText('alex@example.com')).toBe(false);
    expect(isPublishableQueryText('call +1 415 555 0132')).toBe(false);
  });

  it('refuses an empty phrase', () => {
    expect(isPublishableQueryText('   ')).toBe(false);
  });
});

/* ------------------------------------------------------ the other settings */

describe('the query-side settings', () => {
  it('takes a prompt key rather than a template, so the gate stays on the `ai_prompts` row', () => {
    expect(
      SearchNaturalLanguageSchema.safeParse({
        enabled: true,
        promptKey: 'search.nl_query',
        timeoutMs: 3_000,
      }).success,
    ).toBe(true);
  });

  it('refuses a language that is not a BCP-47 tag', () => {
    const voice = { enabled: true, maxBytes: 1_024, timeoutMs: 5_000 };
    expect(SearchVoiceSchema.safeParse({ ...voice, language: 'en-GB' }).success).toBe(true);
    expect(SearchVoiceSchema.safeParse({ ...voice, language: null }).success).toBe(true);
    expect(SearchVoiceSchema.safeParse({ ...voice, language: 'English' }).success).toBe(false);
  });

  it('refuses a suggestion floor of one, which would publish one person’s search', () => {
    const base = {
      enabled: true,
      maxResults: 8,
      minPrefixLength: 3,
      minSearches: 5,
      trendingDays: 7,
      trendingMinSearches: 5,
      trendingMax: 10,
    };
    expect(SearchSuggestionsSettingsSchema.safeParse(base).success).toBe(true);
    expect(SearchSuggestionsSettingsSchema.safeParse({ ...base, minSearches: 1 }).success).toBe(
      false,
    );
    expect(
      SearchSuggestionsSettingsSchema.safeParse({ ...base, trendingMinSearches: 1 }).success,
    ).toBe(false);
  });
});
