/**
 * The AI answer above a business's Q&A (`QA-1`; P83a · TASK-083a; ADR-091).
 *
 * **This file is TASK-083a's acceptance criterion**: *"a RAG answer cites
 * sources, and an answer that cites nothing is refused"*. The first half is one
 * test; the second is the six ways a model can fail to ground itself, each of
 * which has to collapse to the same `available: false` rather than to an error
 * a reader cannot act on.
 *
 * The AI double is the `message-review.test.ts` shape: a `Pick<AiEnginePort>`
 * whose answer is a string, an `Error` or `'hang'` — the last returning a
 * never-resolving promise, which is how the timeout is exercised without a
 * real clock.
 */

import { describe, expect, it, vi } from 'vitest';
import { CONFIG_KEYS } from '@jeiger/contracts';

import { AiRefusedError } from '../../../src/modules/ai/ai.port.js';
import { QaRagService } from '../../../src/modules/content/qa/qa-rag.service.js';
import {
  ANSWERER,
  BUSINESS_ID,
  CATEGORY,
  FakeQaStore,
  fakeBusinessQa,
} from './support/qa-fakes.js';

const PRINCIPAL = { id: '22222222-2222-4222-8222-222222222222' } as never;
const REVIEW_ID = '66666666-6666-4666-8666-666666666666';

/** Whatever the model is made to answer with. */
type Answer = string | Error | 'hang';

class FakeAi {
  calls: { promptKey: string; variables: Record<string, string> }[] = [];

  constructor(
    private readonly answer: Answer,
    private readonly enabled = true,
  ) {}

  async isEnabled(): Promise<boolean> {
    return this.enabled;
  }

  async run(promptKey: string, variables: Record<string, string>): Promise<{ text: string }> {
    this.calls.push({ promptKey, variables });
    if (this.answer === 'hang') return new Promise<never>(() => {});
    if (this.answer instanceof Error) throw this.answer;
    return { text: this.answer };
  }
}

function fakeConfig(overrides: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(
    CONFIG_KEYS.filter((definition) => definition.default !== undefined).map((definition) => [
      definition.key,
      definition.default,
    ]),
  );
  for (const [key, value] of Object.entries(overrides)) values.set(key, value);
  return { get: async (key: string) => values.get(key) };
}

/** `QaService`, reduced to the one method the RAG path calls. */
function fakeQa() {
  return {
    subjectFor: vi.fn(async () => ({
      facts: {
        businessId: BUSINESS_ID,
        name: 'Ramen Bar',
        slug: 'ramen-bar',
        published: true,
        categoryIds: [CATEGORY],
        country: 'US',
      },
      context: { region: 'US' },
      limits: {},
      categoryAllows: true,
    })),
  };
}

interface Harness {
  service: QaRagService;
  ai: FakeAi;
  store: FakeQaStore;
  qa: ReturnType<typeof fakeQa>;
}

async function harness(
  options: {
    answer?: Answer;
    aiEnabled?: boolean;
    flagOn?: boolean;
    config?: Record<string, unknown>;
    withReviews?: boolean;
    withAnswers?: boolean;
    engine?: 'absent';
  } = {},
): Promise<Harness> {
  const ai = new FakeAi(options.answer ?? '{}', options.aiEnabled ?? true);
  const store = new FakeQaStore();
  const qa = fakeQa();

  if (options.withAnswers ?? true) {
    const question = await store.insertQuestion({
      businessId: BUSINESS_ID,
      authorId: ANSWERER,
      body: 'Parking?',
    });
    await store.insertAnswer({
      questionId: question.id,
      businessId: BUSINESS_ID,
      authorId: ANSWERER,
      body: 'Yes, there is a lot behind the building.',
    });
  }

  const reviews = {
    list: vi.fn(async () =>
      (options.withReviews ?? true)
        ? [{ id: REVIEW_ID, text: 'Parking was easy on a weekday.' }]
        : [],
    ),
  };

  const service = new QaRagService(
    qa as never,
    store as never,
    reviews as never,
    fakeConfig(options.config ?? {}) as never,
    { isOn: vi.fn(async () => options.flagOn ?? true) } as never,
    options.engine === 'absent' ? null : (ai as never),
    fakeBusinessQa() as never,
  );

  return { service, ai, store, qa };
}

/* ---------------------------------------------- the acceptance criterion */

describe('a grounded answer cites its sources', () => {
  it('resolves every cited tag to a source that was actually supplied', async () => {
    const h = await harness({
      answer: '{"answer":"Yes, there is a lot behind the building.","citations":["A1","R1"]}',
    });

    const result = await h.service.answer(BUSINESS_ID, 'Do you have parking?', PRINCIPAL);

    expect(result.available).toBe(true);
    expect(result.answer).toBe('Yes, there is a lot behind the building.');
    expect(result.citations).toHaveLength(2);
    expect(result.citations.map((citation) => citation.kind)).toEqual(['answer', 'review']);
    // A citation a reader can open, and the words the model was shown.
    expect(result.citations[1]).toEqual({
      kind: 'review',
      id: REVIEW_ID,
      excerpt: 'Parking was easy on a weekday.',
    });
  });

  it('can cite the listing’s own words, which carry no id', async () => {
    const h = await harness({ answer: '{"answer":"Open until 10pm.","citations":["L1"]}' });

    const result = await h.service.answer(BUSINESS_ID, 'When do you close?', PRINCIPAL);

    expect(result.citations).toEqual([
      { kind: 'listing', id: null, excerpt: expect.stringContaining('tonkotsu') },
    ]);
  });

  it('shows the model tags, the question and the sources, and nothing else', async () => {
    const h = await harness({ answer: '{"answer":"Yes.","citations":["L1"]}' });
    await h.service.answer(BUSINESS_ID, 'Do you have parking?', PRINCIPAL);

    const call = h.ai.calls[0];
    expect(call?.promptKey).toBe('qa.business_answer');
    // The no-PII-leaves-the-platform assertion `waitlist.test.ts` makes: the
    // variable set is exactly this, so a future edit that sent an account id
    // or an address fails here.
    expect(Object.keys(call?.variables ?? {}).toSorted()).toEqual([
      'businessName',
      'question',
      'sources',
    ]);
    expect(call?.variables.sources).toContain('[L1]');
    expect(call?.variables.sources).toContain('[R1]');
  });
});

/* ------------------------------------------- an answer that cites nothing */

describe('an answer that cites nothing is refused', () => {
  it.each([
    ['citations: []', '{"answer":"Yes, they do.","citations":[]}'],
    ['only invented tags', '{"answer":"Yes, they do.","citations":["R9","Z1"]}'],
    ['prose instead of JSON', 'Yes, I believe they have parking.'],
    ['the wrong shape', '{"reply":"Yes."}'],
  ])('refuses %s', async (_case, answer) => {
    const h = await harness({ answer });
    const result = await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(result).toEqual({ available: false, answer: null, citations: [] });
  });

  it('keeps a real citation when the model also invented one', async () => {
    const h = await harness({ answer: '{"answer":"Yes.","citations":["R9","R1"]}' });
    const result = await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(result.available).toBe(true);
    expect(result.citations).toHaveLength(1);
  });
});

/* ------------------------------------------------- the other refusals */

describe('every other way there is no AI answer', () => {
  it('does not ask a model while the flag is off', async () => {
    const h = await harness({ flagOn: false, answer: '{"answer":"Yes.","citations":["L1"]}' });
    const result = await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(result.available).toBe(false);
    expect(h.ai.calls).toHaveLength(0);
  });

  it('does not ask a model while `ai.enabled` is false', async () => {
    const h = await harness({ aiEnabled: false, answer: '{"answer":"Yes.","citations":["L1"]}' });
    const result = await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(result.available).toBe(false);
    expect(h.ai.calls).toHaveLength(0);
  });

  it('answers unavailable where the process has no AI engine at all', async () => {
    const h = await harness({ engine: 'absent' });
    await expect(h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL)).resolves.toEqual({
      available: false,
      answer: null,
      citations: [],
    });
  });

  it('answers unavailable when the prompt is not registered', async () => {
    const h = await harness({
      answer: new AiRefusedError('unknown_prompt', 'no such prompt'),
    });
    const result = await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(result.available).toBe(false);
  });

  it('gives up on a model slower than `qa.rag_timeout_ms` rather than hanging', async () => {
    const h = await harness({ answer: 'hang', config: { 'qa.rag_timeout_ms': 100 } });
    const started = Date.now();
    const result = await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(result.available).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('spends no call when there is nothing to cite', async () => {
    // A listing with no reviews, no prior answers and grounding switched off:
    // a model asked to cite from an empty list would invent a tag.
    const h = await harness({
      withReviews: false,
      withAnswers: false,
      config: { 'qa.rag_grounding': { reviews: 0, answers: 0, excerpt: 400 } },
    });
    (h.service as unknown as { businesses: { grounding: () => Promise<null> } }).businesses = {
      grounding: async () => null,
    };

    const result = await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(result.available).toBe(false);
    expect(h.ai.calls).toHaveLength(0);
  });
});

/* ---------------------------------------------------------- the grounding */

describe('what the model is shown', () => {
  it('consults no reviews when `qa.rag_grounding.reviews` is zero', async () => {
    const h = await harness({
      answer: '{"answer":"Yes.","citations":["L1"]}',
      config: { 'qa.rag_grounding': { reviews: 0, answers: 10, excerpt: 400 } },
    });
    await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);
    expect(h.ai.calls[0]?.variables.sources).not.toContain('[R1]');
  });

  it('excerpts every quoted line, the listing included', async () => {
    /*
     * The listing is a source too, and it was the one this test caught going
     * out whole: only reviews and answers were being trimmed. It is bounded
     * **per line** rather than per block, so a business with a thousand-word
     * history cannot push its opening hours out of the prompt — and "are you
     * open on Sunday?" is one of the two questions a Q&A section exists for.
     */
    const h = await harness({
      answer: '{"answer":"Yes.","citations":["L1"]}',
      config: { 'qa.rag_grounding': { reviews: 10, answers: 10, excerpt: 80 } },
    });
    await h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL);

    const sources = h.ai.calls[0]?.variables.sources ?? '';
    for (const line of sources.split('\n')) {
      // The `[tag] (kind) ` prefix, plus one bounded excerpt.
      expect(line.length).toBeLessThanOrEqual(80 + 20);
    }
    // And the hours survived being last in the block.
    expect(sources).toContain('Hours:');
  });

  it('refuses before the model when the listing is not one this person may ask about', async () => {
    const h = await harness();
    h.qa.subjectFor.mockRejectedValue(new Error('not visible'));
    await expect(h.service.answer(BUSINESS_ID, 'Parking?', PRINCIPAL)).rejects.toThrow(
      'not visible',
    );
    expect(h.ai.calls).toHaveLength(0);
  });
});
