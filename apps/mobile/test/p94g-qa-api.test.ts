/**
 * Q&A, the AI answer and voice search on the phone — the API layer, the paths,
 * the words and the voice state (TASK-094g, `QA-1`, `SRCH-2`).
 *
 * What is proved here rather than on a device: that every Q&A read is parsed
 * with the contracts schema and turns `business_qa` off (503) and a hidden
 * listing (404) into values the screen draws as one sentence; that a re-read of
 * every page shown de-duplicates and fails whole; that the AI answer's odd
 * shapes collapse to "no answer"; that the push's path has a screen file (q687);
 * that the voice request carries one `audio` part built from an
 * `expo-file-system` `File` (q849); that every refusal status is worded; and
 * that a transcript's interpretation is applied with the reader's own filters
 * winning and each chip taken off alone.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  INTERPRETED_FIELDS,
  QA_DEEP_LINK_TEMPLATES,
  businessQuestionPath,
  type QaQuestion,
  type VoiceSearchResult,
} from '@jeiger/contracts';

const mockApi = jest.fn();
const mockApiVoid = jest.fn();
// The native module is absent under Jest; a stand-in `Blob` records the URI it was built for.
jest.mock('expo-file-system', () => ({
  File: class ExpoFileStandIn extends Blob {
    static readonly made: string[] = [];
    constructor(uri: string) {
      super(['bytes']);
      ExpoFileStandIn.made.push(uri);
    }
  },
}));
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {
    ...actual,
    api: (...args: unknown[]) => mockApi(...args),
    apiVoid: (...args: unknown[]) => mockApiVoid(...args),
  };
});

import { ApiError } from '@/lib/api/client';
import { voiceSearchForm } from '@/lib/api/discovery';
import {
  askAi,
  followQaQuestion,
  NO_AI_ANSWER,
  qaQuestion,
  qaQuestions,
  qaQuestionsUpTo,
  qaReportReasons,
  qaRules,
  reportQaPost,
} from '@/lib/api/qa';
import { pathFromDeepLink } from '@/lib/deep-links';
import {
  interpretedChipLabel,
  interpretedRemoveLabel,
  tombstoneSentence,
  voiceRefusalSentence,
  VOICE_COPY,
} from '@/lib/qa-copy';
import { qaScreenPath, questionScreenPath, readQaSort, readQuestionId } from '@/lib/qa-routes';
import { searchFromVoice, visibleChips, withoutInterpreted } from '@/lib/voice-search';

const SITE = 'https://jeiger.app';
const APP = join(__dirname, '..', 'app');
const ID = (n: number): string => `9a777777-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Run the request through the schema the caller passed, as the real client does. */
function answering(...payloads: unknown[]): void {
  let call = 0;
  mockApi.mockImplementation(
    async (_request: unknown, schema: { '~standard': { validate: (v: unknown) => unknown } }) => {
      const payload = payloads[Math.min(call, payloads.length - 1)];
      call += 1;
      if (payload instanceof Error) throw payload;
      const result = (await schema['~standard'].validate(payload)) as {
        value?: unknown;
        issues?: unknown;
      };
      if (result.issues !== undefined) throw new Error('schema refused the fixture');
      return result.value;
    },
  );
}

function apiError(status: number, message = ''): ApiError {
  return new ApiError(status, { code: 'internal_error', message, fieldErrors: [] });
}

export function question(n: number, overrides: Partial<QaQuestion> = {}): QaQuestion {
  return {
    id: ID(n),
    businessId: ID(100),
    author: { id: ID(200), displayName: 'Ana', roleLabel: null, isOwner: false },
    body: `Question ${String(n)}?`,
    status: 'published',
    answerCount: 0,
    followedByViewer: false,
    canEdit: false,
    canDelete: false,
    canModerate: false,
    canAnswer: true,
    editedAt: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    answers: [],
    ...overrides,
  };
}

beforeEach(() => {
  mockApi.mockReset();
  mockApiVoid.mockReset();
});

describe('Q&A reads', () => {
  it('parse with the contracts schema and ask the owner’s own routes', async () => {
    answering({ canAsk: true, questionMax: 500, answerMax: 2_000 });
    expect(await qaRules(ID(100))).toEqual({ canAsk: true, questionMax: 500, answerMax: 2_000 });
    expect(mockApi.mock.calls[0]?.[0]).toMatchObject({ path: `/businesses/${ID(100)}/qa/rules` });

    answering({ items: [question(1)], total: 1, hasMore: false });
    const page = await qaQuestions(ID(100), { sort: 'newest', offset: 10 });
    expect(page).toMatchObject({ total: 1 });
    expect(mockApi.mock.lastCall?.[0]).toMatchObject({
      path: `/businesses/${ID(100)}/qa?sort=newest&limit=10&offset=10`,
    });
  });

  it('turns `business_qa` off (503) into a refusal and a hidden listing (404) into nothing', async () => {
    answering(apiError(503));
    expect(await qaRules(ID(100))).toMatchObject({ refused: true, status: 503 });
    answering(apiError(404));
    expect(await qaQuestion(ID(1))).toBeNull();
    answering(apiError(500));
    await expect(qaQuestion(ID(1))).rejects.toBeInstanceOf(ApiError);
  });

  it('refuses a question whose shape the contract does not recognise', async () => {
    answering({ ...question(1), extra: true });
    await expect(qaQuestion(ID(1))).rejects.toThrow('schema refused');
  });

  it('re-reads every page shown, once per question, and fails whole', async () => {
    answering(
      { items: [question(1), question(2)], total: 3, hasMore: true },
      // Question 2 slid onto the second page between the two reads.
      { items: [question(2), question(3)], total: 3, hasMore: false },
    );
    const all = await qaQuestionsUpTo(ID(100), { sort: 'helpful', pages: 2 });
    expect(all).not.toBeNull();
    if (all === null || 'refused' in all) throw new Error('expected a page');
    expect(all.items.map((item) => item.id)).toEqual([ID(1), ID(2), ID(3)]);
    expect(all).toMatchObject({ total: 3, hasMore: false });

    answering({ items: [question(1)], total: 2, hasMore: true }, apiError(503));
    expect(await qaQuestionsUpTo(ID(100), { sort: 'helpful', pages: 2 })).toMatchObject({
      refused: true,
    });
  });
});

describe('Q&A writes', () => {
  it('follows with PUT and unfollows with DELETE, expecting no body', async () => {
    await followQaQuestion(ID(1), true);
    await followQaQuestion(ID(1), false);
    expect(
      mockApiVoid.mock.calls.map(([request]) => (request as { method: string }).method),
    ).toEqual(['PUT', 'DELETE']);
  });

  it('files a report without an empty note, to the right collection', async () => {
    answering({ caseId: ID(9) });
    await reportQaPost('answer', ID(5), { reason: 'other', note: '   ' });
    expect(mockApi.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/qa/answers/${ID(5)}/reports`,
      body: { reason: 'other' },
    });
    const [request] = mockApi.mock.calls[0] as [{ body: object }];
    expect(request.body).not.toHaveProperty('note');
  });

  it('reads the report reasons for `qa`, and an unreadable list is the empty one', async () => {
    answering({ items: [{ key: 'spam', label: 'Spam', requiresNote: false, extra: 1 }] });
    expect(await qaReportReasons()).toEqual([{ key: 'spam', label: 'Spam', requiresNote: false }]);
    expect(mockApi.mock.calls[0]?.[0]).toMatchObject({ path: '/report-reasons?entityType=qa' });
    answering(apiError(500));
    expect(await qaReportReasons()).toEqual([]);
  });

  it('collapses an unrecognised AI answer into "no answer"', async () => {
    answering({
      available: true,
      answer: 'Yes.',
      citations: [{ kind: 'listing', id: null, excerpt: 'Open daily' }],
    });
    expect(await askAi(ID(100), ' Open on Sunday? ')).toMatchObject({ available: true });
    expect(mockApi.mock.calls[0]?.[0]).toMatchObject({ body: { question: 'Open on Sunday?' } });

    answering({ answer: 'prose' });
    expect(await askAi(ID(100), 'x')).toEqual(NO_AI_ANSWER);
  });
});

describe('paths', () => {
  it('the push’s path opens a screen file, and the web’s own Q&A path does too', () => {
    const path = QA_DEEP_LINK_TEMPLATES.question
      .replace('{{businessSlug}}', 'nori-ramen')
      .replace('{{questionId}}', ID(1));
    expect(path).toBe(businessQuestionPath('nori-ramen', ID(1)));
    expect(pathFromDeepLink(`jeiger:/${path}`, SITE)).toBe(path);
    expect(pathFromDeepLink(`${SITE}${path}`, SITE)).toBe(path);
    expect(questionScreenPath('nori-ramen', ID(1))).toBe(path);
    expect(existsSync(join(APP, 'biz', '[slug]', 'qa', '[questionId].tsx'))).toBe(true);

    expect(qaScreenPath('nori-ramen')).toBe('/biz/nori-ramen/qa');
    expect(existsSync(join(APP, 'biz', '[slug]', 'qa', 'index.tsx'))).toBe(true);
  });

  it('reads only an id and a known sort', () => {
    expect(readQuestionId(ID(1))).toBe(ID(1));
    expect(readQuestionId('../etc')).toBeUndefined();
    expect(readQaSort('newest')).toBe('newest');
    expect(readQaSort(['banana'])).toBe('helpful');
  });
});

describe('words', () => {
  it('names who took a post’s words away', () => {
    expect(tombstoneSentence('answer', 'removed')).toMatch(/Trust & Safety/u);
    expect(tombstoneSentence('question', 'deleted')).toMatch(/withdrawn/u);
  });

  it('words every voice refusal, and a 5xx without a message by its status', () => {
    for (const status of [400, 401, 413, 415, 429, 500, 502, 503]) {
      expect(voiceRefusalSentence(status, '').length).toBeGreaterThan(0);
    }
    // The API's own 4xx sentence is advice; a 5xx's opaque one is not (q680).
    expect(voiceRefusalSentence(413, 'That recording is too long.')).toBe(
      'That recording is too long.',
    );
    expect(voiceRefusalSentence(503, 'An unexpected error occurred.')).toMatch(/not available/u);
    expect(voiceRefusalSentence(400, '')).toBe(VOICE_COPY.failed);
  });

  it('labels a chip for every field an interpretation can fill', () => {
    for (const field of INTERPRETED_FIELDS) {
      expect(interpretedChipLabel(field, 1).length).toBeGreaterThan(0);
      expect(interpretedRemoveLabel(field)).toMatch(/^Search without /u);
    }
    expect(interpretedChipLabel('categoryIds', 2)).toBe('2 categories');
  });
});

describe('the voice request', () => {
  it('carries one `audio` part built from an expo-file-system File, never `{ uri }`', () => {
    const form = voiceSearchForm('file:///cache/recording.m4a');
    const parts = [...(form as unknown as { entries(): Iterable<[string, unknown]> }).entries()];
    expect(parts.map(([name]) => name)).toEqual(['audio']);
    expect(parts[0]?.[1]).toBeInstanceOf(Blob);
    const { File } = jest.requireMock<{ File: { made: string[] } }>('expo-file-system');
    expect(File.made).toContain('file:///cache/recording.m4a');
  });
});

describe('what a spoken search does to the tab', () => {
  const heard = (overrides: Partial<NonNullable<VoiceSearchResult['interpretation']>> = {}) =>
    ({
      text: ' ramen open now ',
      interpretation: {
        text: 'ramen',
        openNow: true,
        categoryIds: [ID(40)],
        priceLevels: [2],
        inferred: ['open now', 'ramen restaurants'],
        ...overrides,
      },
    }) satisfies VoiceSearchResult;

  it('searches the transcript with the interpretation, the reader’s own filters winning', () => {
    const state = searchFromVoice({ q: 'old', cursor: 'c', priceLevels: [4] }, heard());
    expect(state).toEqual({
      text: 'ramen open now',
      filters: { priceLevels: [4], categoryIds: [ID(40)], openNow: true },
      chips: { fields: ['categoryIds', 'openNow'], inferred: ['open now', 'ramen restaurants'] },
    });
  });

  it('keeps the filters and draws no chips when nothing was understood', () => {
    expect(searchFromVoice({ openNow: true }, { text: 'ramen', interpretation: null })).toEqual({
      text: 'ramen',
      filters: { openNow: true },
      chips: { fields: [], inferred: [] },
    });
  });

  it('treats silence as nothing to search for', () => {
    expect(searchFromVoice({}, { text: '  ', interpretation: null })).toBeNull();
  });

  it('takes one chip off with its filter, and hides a chip whose filter is gone', () => {
    const state = searchFromVoice({}, heard());
    if (state === null) throw new Error('expected a state');
    const next = withoutInterpreted(state.filters, state.chips, 'openNow');
    expect(next.filters).not.toHaveProperty('openNow');
    expect(next.filters).toMatchObject({ categoryIds: [ID(40)], priceLevels: [2] });
    expect(next.chips.fields).toEqual(['categoryIds', 'priceLevels']);

    // The reader cleared the category in the filter sheet: its chip goes too.
    const { categoryIds: _gone, ...cleared } = next.filters;
    expect(visibleChips(cleared, next.chips)).toEqual(['priceLevels']);
  });
});
