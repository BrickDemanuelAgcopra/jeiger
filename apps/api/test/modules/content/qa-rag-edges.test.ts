/**
 * `QaRagService` — the grounding paths `qa-rag.test.ts` leaves: a listing with
 * no country, a listing whose optional fields are empty, a listing that cannot
 * be read, sources switched off by a count of zero, sources that fail (with
 * anything thrown), and nothing left to cite.
 */

import { describe, expect, it, vi } from 'vitest';

import { QaRagService } from '../../../src/modules/content/qa/qa-rag.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const PRINCIPAL = { id: 'asker' } as Principal;

interface Options {
  country?: string | null;
  grounding?: 'fail' | 'bare' | 'full';
  answers?: number;
  reviews?: number;
  answersFail?: unknown;
  reviewsFail?: unknown;
  completion?: string;
}

function harness(options: Options = {}) {
  const qa = {
    subjectFor: vi.fn(async () => ({
      facts: {
        name: 'Ramen Bar',
        country: options.country === undefined ? 'US' : options.country,
        categoryIds: ['c'],
      },
      context: {},
    })),
  };
  const store = {
    listAnswersForBusiness: vi.fn(async () => {
      if (options.answersFail !== undefined) throw options.answersFail;
      return [{ id: 'a1', body: 'There is street parking.' }];
    }),
  };
  const reviews = {
    list: vi.fn(async () => {
      if (options.reviewsFail !== undefined) throw options.reviewsFail;
      return [{ id: 'r1', text: 'Parking was easy.' }];
    }),
  };
  const values: Record<string, unknown> = {
    'qa.rag_prompt_key': 'qa.rag',
    'qa.rag_timeout_ms': 1_000,
    'qa.rag_grounding': {
      answers: options.answers ?? 3,
      reviews: options.reviews ?? 3,
      excerpt: 200,
    },
  };
  const config = { get: vi.fn(async (key: string) => values[key]) };
  const ai = {
    isEnabled: vi.fn(async () => true),
    run: vi.fn(async (_key: string, _variables: unknown, _context: unknown) => ({
      text: options.completion ?? '{"answer":"Yes.","citations":["L1"]}',
    })),
  };
  const grounding =
    options.grounding === 'fail'
      ? vi.fn(async () => {
          throw new Error('listing unreadable');
        })
      : vi.fn(async () =>
          options.grounding === 'full'
            ? {
                name: 'Ramen Bar',
                description: 'Tonkotsu counter.',
                specialties: ['Tonkotsu'],
                history: 'Since 1999.',
                highlights: ['Late opening'],
                priceLevel: 2,
                address: '1 Main St',
                attributes: [{ label: 'Parking', value: 'Street' }],
                hours: ['Mon 11:00–22:00'],
              }
            : {
                name: 'Ramen Bar',
                description: null,
                specialties: [],
                history: null,
                highlights: [],
                priceLevel: null,
                address: null,
                attributes: [],
                hours: [],
              },
        );
  const flags = { isOn: vi.fn(async () => true) };
  const service = new QaRagService(
    qa as never,
    store as never,
    reviews as never,
    config as never,
    flags as never,
    ai as never,
    { grounding } as never,
  );
  return { service, ai, flags, store, reviews };
}

function sourcesOf(h: ReturnType<typeof harness>): string {
  const variables = h.ai.run.mock.calls[0]?.[1] as { sources: string } | undefined;
  return variables?.sources ?? '';
}

describe('QaRagService grounding', () => {
  it('asks without a country when the listing has none', async () => {
    const h = harness({ country: null, grounding: 'full' });
    const result = await h.service.answer(BUSINESS, 'Parking?', PRINCIPAL);
    expect(result.available).toBe(true);
    expect(h.flags.isOn).toHaveBeenCalledWith('ai_business_qa', { userId: 'asker' });
    expect(h.ai.run.mock.calls[0]?.[2]).toEqual({
      userId: 'asker',
      audience: 'consumer',
      categoryIds: ['c'],
    });
  });

  it('renders every listing field it has, each on its own line', async () => {
    const h = harness({ grounding: 'full', answers: 0, reviews: 0 });
    await h.service.answer(BUSINESS, 'Parking?', PRINCIPAL);
    const sources = sourcesOf(h);
    expect(sources.startsWith('[L1] (listing)')).toBe(true);
    expect(sources).toContain('Specialties: Tonkotsu');
    expect(sources).toContain('Highlights: Late opening');
    expect(sources).toContain('Since 1999.');
    expect(sources).toContain('Price level: $$');
    expect(sources).toContain('Parking: Street');
    expect(sources).toContain('Hours: Mon 11:00–22:00');
    expect(h.store.listAnswersForBusiness).not.toHaveBeenCalled();
    expect(h.reviews.list).not.toHaveBeenCalled();
  });

  it('drops a listing with nothing to say, and one that cannot be read', async () => {
    const bare = harness({ grounding: 'bare', completion: '{"answer":"Yes.","citations":["A1"]}' });
    expect((await bare.service.answer(BUSINESS, 'Parking?', PRINCIPAL)).available).toBe(true);
    expect(sourcesOf(bare)).not.toContain('[L1]');
    expect(sourcesOf(bare)).toContain('[A1] (answer) There is street parking.');
    expect(sourcesOf(bare)).toContain('[R1] (review) Parking was easy.');

    const unreadable = harness({
      grounding: 'fail',
      completion: '{"answer":"Yes.","citations":["R1"]}',
    });
    expect((await unreadable.service.answer(BUSINESS, 'Parking?', PRINCIPAL)).available).toBe(true);
  });

  it('leaves out sources that fail, whatever they throw, and refuses with nothing left', async () => {
    const h = harness({
      grounding: 'bare',
      answersFail: new Error('db'),
      reviewsFail: 'db',
    });
    expect(await h.service.answer(BUSINESS, 'Parking?', PRINCIPAL)).toEqual({
      available: false,
      answer: null,
      citations: [],
    });
    expect(h.ai.run).not.toHaveBeenCalled();
  });
});
