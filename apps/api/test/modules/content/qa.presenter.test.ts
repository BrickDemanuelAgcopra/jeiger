/**
 * `QaPresenter` — the author label and the per-viewer affordances.
 *
 * What a row does not hold: who the author is at this listing *now* (the owner
 * outranks every other role, a role read that fails labels nobody rather than
 * failing the page), and which buttons this viewer may press (no vote on your
 * own answer, nothing on a tombstone, no answer box where the category has no
 * Q&A).
 */

import { describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';
import type {
  BusinessAnswerRow,
  BusinessQuestionRow,
} from '../../../src/modules/content/qa/entities/qa.entity.js';
import { QaPresenter } from '../../../src/modules/content/qa/qa.presenter.js';
import { ANSWERER, ASKER, BUSINESS_ID, OWNER } from './support/qa-fakes.js';

const MANAGER = '66666666-6666-4666-8666-666666666666';
const created = new Date('2026-03-01T10:00:00Z');

function question(overrides: Partial<BusinessQuestionRow> = {}): BusinessQuestionRow {
  return {
    id: 'q1',
    businessId: BUSINESS_ID,
    authorId: ASKER,
    body: 'Parking?',
    status: 'published',
    answerCount: 2,
    editedAt: null,
    removedBy: null,
    removalReason: null,
    createdAt: created,
    updatedAt: created,
    ...overrides,
  } as BusinessQuestionRow;
}

function answer(overrides: Partial<BusinessAnswerRow> = {}): BusinessAnswerRow {
  return {
    id: 'a1',
    questionId: 'q1',
    businessId: BUSINESS_ID,
    authorId: ANSWERER,
    body: 'Yes',
    status: 'published',
    helpfulCount: 0,
    editedAt: null,
    removedBy: null,
    removalReason: null,
    createdAt: created,
    updatedAt: created,
    ...overrides,
  } as BusinessAnswerRow;
}

const viewer = (id: string) => ({ id }) as Principal;

function presenter(
  options: {
    assignments?: { userId: string; role: string }[] | Error;
    canModerate?: boolean;
    voted?: string[];
    followed?: string[];
    names?: Map<string, string> | null;
  } = {},
) {
  const store = {
    votedAmong: vi.fn(async () => new Set(options.voted ?? [])),
    followedAmong: vi.fn(async () => new Set(options.followed ?? [])),
  };
  const rbac = {
    can: vi.fn(async () => options.canModerate ?? false),
    assignmentsAt: vi.fn(async () => {
      if (options.assignments instanceof Error) throw options.assignments;
      return options.assignments ?? [];
    }),
  };
  const names =
    options.names === null
      ? null
      : { displayNamesOf: vi.fn(async () => options.names ?? new Map<string, string>()) };
  return {
    store,
    rbac,
    names,
    presenter: new QaPresenter(store as never, rbac as never, names as never),
  };
}

describe('author labels', () => {
  it('labels the owner Owner, whatever else they hold, and others by the catalogue', async () => {
    const h = presenter({
      assignments: [
        { userId: ANSWERER, role: 'business.manager' },
        { userId: ANSWERER, role: 'business.owner' },
        { userId: ANSWERER, role: 'business.marketing' },
        { userId: MANAGER, role: 'business.manager' },
        { userId: MANAGER, role: 'business.marketing' },
        { userId: ASKER, role: 'no.such.role' },
      ],
      names: new Map([[ANSWERER, 'Ann']]),
    });

    const [q] = await h.presenter.present(
      [question()],
      [answer(), answer({ id: 'a2', authorId: MANAGER })],
      { viewer: null, businessId: BUSINESS_ID, canAnswer: true },
    );

    expect(q?.author).toEqual({ id: ASKER, displayName: null, roleLabel: null, isOwner: false });
    const byId = new Map(q?.answers.map((a) => [a.id, a.author]));
    expect(byId.get('a1')).toEqual({
      id: ANSWERER,
      displayName: 'Ann',
      roleLabel: 'Owner',
      isOwner: true,
    });
    expect(byId.get('a2')).toMatchObject({ roleLabel: 'Manager', isOwner: false });
  });

  it('labels nobody when the role read fails, and still renders', async () => {
    const h = presenter({ assignments: new Error('rbac down') });
    const [q] = await h.presenter.present([question()], [answer()], {
      viewer: null,
      businessId: BUSINESS_ID,
      canAnswer: true,
    });
    expect(q?.answers[0]?.author).toMatchObject({ roleLabel: null, isOwner: false });
  });

  it('asks for no names without a lookup or without authors', async () => {
    const without = presenter({ names: null });
    const [q] = await without.presenter.present([question()], [], {
      viewer: null,
      businessId: BUSINESS_ID,
      canAnswer: true,
    });
    expect(q?.author?.displayName).toBeNull();

    const noAuthors = presenter();
    await noAuthors.presenter.present([question({ authorId: null, status: 'deleted' })], [], {
      viewer: null,
      businessId: BUSINESS_ID,
      canAnswer: true,
    });
    expect(noAuthors.names?.displayNamesOf).not.toHaveBeenCalled();
  });

  it('names nobody on a tombstone and hides its body', async () => {
    const h = presenter();
    const [q] = await h.presenter.present(
      [question({ status: 'removed', body: null })],
      [answer({ status: 'deleted', body: null })],
      { viewer: viewer(ASKER), businessId: BUSINESS_ID, canAnswer: true },
    );
    expect(q?.author).toBeNull();
    expect(q?.body).toBeNull();
    expect(q?.canAnswer).toBe(false);
    expect(q?.canEdit).toBe(false);
    expect(q?.answers[0]?.author).toBeNull();
    expect(q?.answers[0]?.canVote).toBe(false);
  });
});

describe('viewer affordances', () => {
  it('gives an anonymous viewer nothing to press and reads nothing about them', async () => {
    const h = presenter();
    const [q] = await h.presenter.present([question()], [answer()], {
      viewer: null,
      businessId: BUSINESS_ID,
      canAnswer: true,
    });
    expect(q).toMatchObject({
      canEdit: false,
      canDelete: false,
      canModerate: false,
      canAnswer: false,
      followedByViewer: false,
    });
    expect(q?.answers[0]).toMatchObject({ canVote: false, votedHelpful: false });
    expect(h.store.votedAmong).not.toHaveBeenCalled();
    expect(h.rbac.can).not.toHaveBeenCalled();
  });

  it('lets an author edit their own post but not vote on their own answer', async () => {
    const h = presenter({ voted: ['a2'], followed: ['q1'], canModerate: true });
    const edited = new Date('2026-03-02T00:00:00Z');
    const [q] = await h.presenter.present(
      [question({ editedAt: edited })],
      [
        answer({ authorId: ASKER, helpfulCount: 1 }),
        answer({ id: 'a2', authorId: ANSWERER, helpfulCount: 5 }),
      ],
      { viewer: viewer(ASKER), businessId: BUSINESS_ID, canAnswer: true },
    );

    expect(q).toMatchObject({
      canEdit: true,
      canDelete: true,
      canModerate: true,
      canAnswer: true,
      followedByViewer: true,
      editedAt: edited.toISOString(),
      createdAt: created.toISOString(),
    });
    // Most helpful first.
    expect(q?.answers.map((a) => a.id)).toEqual(['a2', 'a1']);
    const [other, own] = q?.answers ?? [];
    expect(own).toMatchObject({ canEdit: true, canDelete: true, canVote: false });
    expect(other).toMatchObject({ canEdit: false, canVote: true, votedHelpful: true });
    expect(h.rbac.can).toHaveBeenCalledWith(ASKER, 'permission.content.moderate');
  });

  it('offers no answer box where the category has no Q&A, and an empty thread', async () => {
    const h = presenter();
    const [q] = await h.presenter.present([question()], [answer({ questionId: 'other' })], {
      viewer: viewer(ANSWERER),
      businessId: BUSINESS_ID,
      canAnswer: false,
    });
    expect(q?.canAnswer).toBe(false);
    expect(q?.answers).toEqual([]);
    expect(q?.canEdit).toBe(false);
  });

  it('carries an answer edit instant', async () => {
    const edited = new Date('2026-03-05T00:00:00Z');
    const h = presenter({ assignments: [{ userId: OWNER, role: 'business.owner' }] });
    const [q] = await h.presenter.present([question()], [answer({ editedAt: edited })], {
      viewer: null,
      businessId: BUSINESS_ID,
      canAnswer: true,
    });
    expect(q?.answers[0]?.editedAt).toBe(edited.toISOString());
  });
});
