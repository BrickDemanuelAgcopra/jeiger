/**
 * The three content data-rights contributors — reviews, collections and Q&A.
 *
 * Each registers under its own name, erases inside one transaction (reviews
 * rebuilding every touched aggregate, Q&A recounting every answer a vote held
 * up and every question an answer counted towards), and exports only what the
 * person themselves wrote.
 */

import { describe, expect, it, vi } from 'vitest';

import type { DataRightsContributor } from '../../../src/infra/data-rights/data-rights.types.js';
import { CollectionDataRightsContributor } from '../../../src/modules/content/collections/collection-data-rights.contributor.js';
import { QaDataRightsContributor } from '../../../src/modules/content/qa/qa-data-rights.contributor.js';
import { ReviewDataRightsContributor } from '../../../src/modules/content/reviews/review-data-rights.contributor.js';

const USER = 'aaaaaaaa-4444-4444-8444-444444444444';
const at = new Date('2026-05-01T00:00:00Z');

function registry() {
  const registered: DataRightsContributor[] = [];
  return {
    registered,
    registry: { register: vi.fn((c: DataRightsContributor) => registered.push(c)) },
  };
}

const dataSource = {
  transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run('manager'),
  // TASK-243h: the rated criteria the export carries.
  query: async () => [{ review_id: 'r1', criterion: 'greens', rating: 4 }],
};

describe('reviews', () => {
  function build(touched: { entityType: string; entityId: string }[]) {
    const store = {
      eraseFor: vi.fn(async () => ({ removed: { reviews: touched.length }, touched })),
      listByAuthor: vi.fn(async () => [
        {
          id: 'r1',
          entityType: 'business',
          entityId: 'b',
          rating: 4,
          text: 'Good',
          mediaIds: [],
          status: 'published',
          recommended: false,
          recommendationKind: 'spam',
          recommendationScore: '0.75',
          recommendationDecidedBy: 'mod',
          recommendationDecidedAt: at,
          helpfulCount: 2,
          createdAt: at,
          editedAt: at,
        },
        {
          id: 'r2',
          entityType: 'product',
          entityId: 'p',
          rating: 5,
          text: null,
          mediaIds: ['m'],
          status: 'pending',
          recommended: true,
          recommendationKind: null,
          recommendationScore: null,
          recommendationDecidedBy: null,
          recommendationDecidedAt: null,
          helpfulCount: 0,
          createdAt: at,
          editedAt: null,
        },
      ]),
    };
    const aggregates = { recompute: vi.fn(async () => undefined) };
    const r = registry();
    const contributor = new ReviewDataRightsContributor(
      dataSource as never,
      store as never,
      aggregates as never,
      r.registry as never,
    );
    contributor.onModuleInit();
    return { store, aggregates, contributor: r.registered[0] };
  }

  it('registers, erases and rebuilds every touched aggregate in the transaction', async () => {
    const h = build([
      { entityType: 'business', entityId: 'b' },
      { entityType: 'product', entityId: 'p' },
    ]);
    expect(h.contributor?.name).toBe('reviews');
    expect(await h.contributor?.erase(USER)).toEqual({ removed: { reviews: 2 } });
    expect(h.aggregates.recompute.mock.calls).toEqual([
      ['business', 'b', 'manager'],
      ['product', 'p', 'manager'],
    ]);
  });

  it('exports the person’s reviews with the machine’s recommendation but not the moderator', async () => {
    const h = build([]);
    const exported = (await h.contributor?.exportFor(USER)) as {
      reviews: Record<string, unknown>[];
    };
    expect(exported.reviews[0]).toMatchObject({
      id: 'r1',
      recommendation: {
        kind: 'spam',
        score: 0.75,
        decidedByAdministrator: true,
        decidedAt: at.toISOString(),
      },
      criteria: [{ key: 'greens', rating: 4 }],
      editedAt: at.toISOString(),
      createdAt: at.toISOString(),
    });
    expect(JSON.stringify(exported)).not.toContain('mod');
    expect(exported.reviews[1]).toMatchObject({
      recommendation: { kind: null, score: null, decidedByAdministrator: false, decidedAt: null },
      criteria: [],
      editedAt: null,
    });
  });
});

describe('collections', () => {
  it('registers, erases in a transaction and exports owned lists, joins and follows', async () => {
    const store = {
      eraseFor: vi.fn(async () => ({ collections: 1 })),
      ownedRaw: vi.fn(async () => [
        {
          id: 'c',
          kind: 'custom',
          name: 'Trip',
          description: null,
          visibility: 'private',
          createdAt: at,
        },
      ]),
      listItems: vi.fn(async () => [
        { entityType: 'business', entityId: 'b', note: 'nice', createdAt: at },
      ]),
      listCollaborations: vi.fn(async () => [
        { collectionId: 'x', status: 'accepted', invitedAt: at, respondedAt: at },
        { collectionId: 'y', status: 'pending', invitedAt: at, respondedAt: null },
      ]),
      listFollows: vi.fn(async () => [{ collectionId: 'z', createdAt: at }]),
    };
    const r = registry();
    new CollectionDataRightsContributor(
      dataSource as never,
      store as never,
      r.registry as never,
    ).onModuleInit();
    const contributor = r.registered[0];

    expect(contributor?.name).toBe('collections');
    expect(await contributor?.erase(USER)).toEqual({ removed: { collections: 1 } });
    expect(store.eraseFor).toHaveBeenCalledWith(USER, 'manager');
    expect(await contributor?.exportFor(USER)).toEqual({
      collections: [
        {
          id: 'c',
          kind: 'custom',
          name: 'Trip',
          description: null,
          visibility: 'private',
          createdAt: at.toISOString(),
          items: [
            { entityType: 'business', entityId: 'b', note: 'nice', addedAt: at.toISOString() },
          ],
        },
      ],
      collaborations: [
        {
          collectionId: 'x',
          status: 'accepted',
          invitedAt: at.toISOString(),
          respondedAt: at.toISOString(),
        },
        { collectionId: 'y', status: 'pending', invitedAt: at.toISOString(), respondedAt: null },
      ],
      follows: [{ collectionId: 'z', followedAt: at.toISOString() }],
    });
  });
});

describe('Q&A', () => {
  function build() {
    const store = {
      votesByUser: vi.fn(async () => [
        { answerId: 'a1', createdAt: at },
        { answerId: 'a1', createdAt: at },
        { answerId: 'a2', createdAt: at },
      ]),
      deleteVotesBy: vi.fn(async () => undefined),
      recountHelpful: vi.fn(async () => undefined),
      deleteFollowsBy: vi.fn(async () => undefined),
      eraseAuthored: vi.fn(async (kind: string) =>
        kind === 'question'
          ? [{ id: 'q9', questionId: null }]
          : [
              { id: 'x', questionId: 'q1' },
              { id: 'y', questionId: 'q1' },
              { id: 'z', questionId: null },
            ],
      ),
      recomputeAnswerCount: vi.fn(async () => undefined),
      questionsByAuthor: vi.fn(async () => [
        {
          id: 'q',
          businessId: 'b',
          body: 'Q',
          status: 'published',
          answerCount: 1,
          createdAt: at,
          editedAt: null,
        },
      ]),
      answersByAuthor: vi.fn(async () => [
        {
          id: 'a',
          questionId: 'q',
          businessId: 'b',
          body: 'A',
          status: 'published',
          helpfulCount: 3,
          createdAt: at,
          editedAt: at,
        },
      ]),
    };
    const r = registry();
    new QaDataRightsContributor(
      dataSource as never,
      store as never,
      r.registry as never,
    ).onModuleInit();
    return { store, contributor: r.registered[0] };
  }

  it('recounts each held-up answer and each counted question once', async () => {
    const h = build();
    expect(h.contributor?.name).toBe('business_qa');
    expect(await h.contributor?.erase(USER)).toEqual({
      removed: { business_answer_votes: 3 },
      retained: { business_questions: 1, business_answers: 3 },
    });
    expect(h.store.recountHelpful.mock.calls.map((c: unknown[]) => c[0])).toEqual(['a1', 'a2']);
    expect(h.store.recomputeAnswerCount.mock.calls.map((c: unknown[]) => c[0])).toEqual(['q1']);
    expect(h.store.deleteFollowsBy).toHaveBeenCalledWith(USER, 'manager');
  });

  it('exports what the person wrote and which answers they voted for', async () => {
    const exported = (await build().contributor?.exportFor(USER)) as Record<string, unknown[]>;
    expect(exported.questions).toEqual([
      {
        id: 'q',
        businessId: 'b',
        body: 'Q',
        status: 'published',
        answerCount: 1,
        createdAt: at.toISOString(),
        editedAt: null,
      },
    ]);
    expect(exported.answers?.[0]).toMatchObject({ id: 'a', editedAt: at.toISOString() });
    expect(exported.helpfulVotes).toHaveLength(3);
  });
});
