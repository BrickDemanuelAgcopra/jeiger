/**
 * Business Q&A's three rules (`QA-1`; P83a · TASK-083a; ADR-091).
 *
 * `qaCategoryAllows` is swept against a reference that states the same three
 * semantics a different way, because the interesting cases are the two
 * asymmetric ones — an empty list allows everything, an empty path allows
 * nothing — and a hand-written table would only ever contain the cases whoever
 * wrote it thought of.
 *
 * `parseRagAnswer` is the acceptance criterion's other half: "a RAG answer
 * cites sources" is only checkable if an answer that cites nothing, or cites
 * something nobody supplied, is refused rather than returned.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  compareQaAnswers,
  parseRagAnswer,
  QaAiAnswerSchema,
  QaAuthorSchema,
  qaCategoryAllows,
  qaCategoryAllowsAny,
  QaLimitsSchema,
  QaRagAnswerSchema,
  type QaGroundingSource,
} from '../src/index.js';

const node = (id: string) => ({ id });
const answer = (id: string, helpfulCount: number, createdAt: string) => ({
  id,
  helpfulCount,
  createdAt,
});

/* --------------------------------------------------------- category rules */

describe('qaCategoryAllows', () => {
  it('is no rule at all when the list is empty', () => {
    expect(qaCategoryAllows([], [])).toBe(true);
    expect(qaCategoryAllows([], [node('food')])).toBe(true);
  });

  it('matches anywhere on the path, so a parent covers its children', () => {
    const path = [node('food'), node('restaurants'), node('ramen')];
    expect(qaCategoryAllows(['food'], path)).toBe(true);
    expect(qaCategoryAllows(['ramen'], path)).toBe(true);
    expect(qaCategoryAllows(['dentists'], path)).toBe(false);
  });

  it('refuses a business whose category could not be established', () => {
    expect(qaCategoryAllows(['food'], [])).toBe(false);
  });

  it('agrees with a reference statement of the same three semantics', () => {
    const id = fc.constantFrom('food', 'restaurants', 'ramen', 'dentists', 'salons');
    fc.assert(
      fc.property(fc.array(id, { maxLength: 5 }), fc.array(id, { maxLength: 5 }), (ids, path) => {
        const reference =
          ids.length === 0
            ? true
            : path.length === 0
              ? false
              : path.some((candidate) => ids.includes(candidate));
        return qaCategoryAllows(ids, path.map(node)) === reference;
      }),
    );
  });
});

describe('qaCategoryAllowsAny', () => {
  it('needs one qualifying path out of several', () => {
    const enabled = ['restaurants'];
    const food = [node('food'), node('restaurants')];
    const retail = [node('retail'), node('grocers')];
    expect(qaCategoryAllowsAny(enabled, [retail, food])).toBe(true);
    expect(qaCategoryAllowsAny(enabled, [retail])).toBe(false);
  });

  it('refuses a business with no categories once a list exists, and allows it before', () => {
    expect(qaCategoryAllowsAny(['restaurants'], [])).toBe(false);
    expect(qaCategoryAllowsAny([], [])).toBe(true);
  });
});

/* ------------------------------------------------------------- answer order */

describe('compareQaAnswers', () => {
  it('puts the most helpful first, then the most recent', () => {
    const rows = [
      answer('a', 0, '2026-09-01T00:00:00.000Z'),
      answer('b', 3, '2026-08-01T00:00:00.000Z'),
      answer('c', 3, '2026-09-02T00:00:00.000Z'),
    ];
    expect(rows.toSorted(compareQaAnswers).map((row) => row.id)).toEqual(['c', 'b', 'a']);
  });

  it('is a total order, so two identical rows never swap between reads', () => {
    const at = '2026-09-01T00:00:00.000Z';
    const rows = [answer('b', 1, at), answer('a', 1, at)];
    expect(rows.toSorted(compareQaAnswers).map((row) => row.id)).toEqual(['a', 'b']);
    expect(
      rows
        .toReversed()
        .toSorted(compareQaAnswers)
        .map((row) => row.id),
    ).toEqual(['a', 'b']);
  });
});

/* ------------------------------------------------------------ the RAG answer */

const sources: readonly QaGroundingSource[] = [
  { tag: 'L1', citation: { kind: 'listing', id: null, excerpt: 'Open until 10pm.' } },
  {
    tag: 'R1',
    citation: {
      kind: 'review',
      id: '11111111-1111-4111-8111-111111111111',
      excerpt: 'Parking was easy.',
    },
  },
  {
    tag: 'A1',
    citation: {
      kind: 'answer',
      id: '22222222-2222-4222-8222-222222222222',
      excerpt: 'Yes, there is a lot behind the building.',
    },
  },
];

describe('parseRagAnswer', () => {
  it('returns the answer with every cited source resolved', () => {
    const parsed = parseRagAnswer('{"answer":"Yes.","citations":["R1","A1"]}', sources);
    expect(parsed).not.toBeNull();
    expect(parsed?.answer).toBe('Yes.');
    expect(parsed?.citations.map((citation) => citation.kind)).toEqual(['review', 'answer']);
    expect(parsed?.citations[0]?.excerpt).toBe('Parking was easy.');
    // What it returns is what the wire schema accepts.
    expect(QaRagAnswerSchema.safeParse(parsed).success).toBe(true);
  });

  it('reads an answer the model wrapped in prose or a fence', () => {
    const fenced = '```json\n{"answer":"Yes.","citations":["L1"]}\n```';
    expect(parseRagAnswer(fenced, sources)?.answer).toBe('Yes.');
    expect(
      parseRagAnswer('Sure! {"answer":"Yes.","citations":["L1"]} Hope that helps.', sources),
    ).not.toBeNull();
  });

  it('drops a tag nobody supplied but keeps an answer that also cited a real one', () => {
    const parsed = parseRagAnswer('{"answer":"Yes.","citations":["R9","R1"]}', sources);
    expect(parsed?.citations).toHaveLength(1);
    expect(parsed?.citations[0]?.kind).toBe('review');
  });

  it('deduplicates a source cited twice, case-insensitively', () => {
    const parsed = parseRagAnswer('{"answer":"Yes.","citations":["r1","R1"]}', sources);
    expect(parsed?.citations).toHaveLength(1);
  });

  it.each([
    ['prose instead of JSON', 'I think they probably do have parking.'],
    ['the wrong shape', '{"reply":"Yes."}'],
    ['broken JSON', '{"answer":"Yes.","citations":['],
    ['an empty answer', '{"answer":"   ","citations":["R1"]}'],
    ['no citations at all', '{"answer":"Yes.","citations":[]}'],
    ['only invented citations', '{"answer":"Yes.","citations":["R9","Z2"]}'],
  ])('refuses %s', (_case, text) => {
    expect(parseRagAnswer(text, sources)).toBeNull();
  });

  it('refuses everything when nothing was supplied to cite', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        return parseRagAnswer(JSON.stringify({ answer: text, citations: ['R1'] }), []) === null;
      }),
    );
  });
});

/* ------------------------------------------------------------- wire schemas */

describe('the wire schemas', () => {
  it('refuses a citation shape that is not one of the three kinds', () => {
    expect(
      QaRagAnswerSchema.safeParse({
        answer: 'Yes.',
        citations: [{ kind: 'website', id: null, excerpt: 'x' }],
      }).success,
    ).toBe(false);
  });

  it('lets an unavailable AI answer carry no answer and no citations', () => {
    const parsed = QaAiAnswerSchema.safeParse({ available: false, answer: null, citations: [] });
    expect(parsed.success).toBe(true);
  });

  it('keeps the owner indicator separate from the role label', () => {
    const author = QaAuthorSchema.parse({
      id: '33333333-3333-4333-8333-333333333333',
      displayName: 'Dana',
      roleLabel: 'Customer Service',
      isOwner: false,
    });
    expect(author.isOwner).toBe(false);
    expect(QaAuthorSchema.safeParse({ ...author, roleLabel: '' }).success).toBe(false);
  });

  it('bounds a question below an answer', () => {
    const limits = QaLimitsSchema.parse({
      questionsPerDay: 10,
      answersPerDay: 30,
      questionMax: 500,
      answerMax: 2000,
      answersPerQuestion: 3,
    });
    expect(limits.questionMax).toBeLessThan(limits.answerMax);
    expect(QaLimitsSchema.safeParse({ ...limits, questionMax: 100_000 }).success).toBe(false);
  });
});
