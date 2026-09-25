/**
 * The Talk forum's pure vocabulary (P88b · TASK-088b; ADR-113).
 *
 * `forumCategoryScope` decides which threads a category's board shows, so it
 * is swept against a naive definition ("every category whose ancestor chain
 * reaches the root") over arbitrary forests. The two predicates are the rules
 * the board query and the reply path restate in SQL and under a lock; each is
 * held to its sentence here.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  COMMUNITY_POST_STATUSES,
  CONFIG_KEYS,
  FORUM_SORTS,
  ForumLimitsSchema,
  ForumThreadSchema,
  ForumThreadUpdateSchema,
  ForumThreadWriteSchema,
  FORUM_REFUSALS,
  detailFieldErrorsOf,
  forumCategoryOptionLabel,
  forumCategoryOptions,
  forumCategoryScope,
  forumComposerState,
  forumQuotaOf,
  forumRefusalOf,
  forumReplyBox,
  forumReportNoteRequired,
  forumThreadListed,
  forumThreadOpen,
  forumThreadPath,
} from '../src/index.js';

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A forest of `size` nodes: each node's parent is an earlier node, or none. */
const forest = fc
  .integer({ min: 1, max: 40 })
  .chain((size) =>
    fc.tuple(
      ...Array.from({ length: size }, (_, index) =>
        index === 0
          ? fc.constant<number | null>(null)
          : fc.option(fc.integer({ min: 0, max: index - 1 }), { nil: null }),
      ),
    ),
  )
  .map((parents) =>
    parents.map((parent, index) => ({
      id: ID(index),
      parentId: parent === null ? null : ID(parent),
    })),
  );

/** The definition: a node is in scope when walking its parents reaches the root. */
function naiveScope(
  categories: readonly { id: string; parentId: string | null }[],
  rootId: string,
): Set<string> {
  const parentOf = new Map(categories.map((category) => [category.id, category.parentId]));
  const scope = new Set<string>([rootId]);
  for (const category of categories) {
    let cursor: string | null | undefined = category.id;
    while (cursor !== null && cursor !== undefined) {
      if (cursor === rootId) {
        scope.add(category.id);
        break;
      }
      cursor = parentOf.get(cursor);
    }
  }
  return scope;
}

describe('forumCategoryScope', () => {
  it('is the root and every descendant, for any forest and any root', () => {
    fc.assert(
      fc.property(forest, fc.nat(), (categories, pick) => {
        const root = categories[pick % categories.length];
        if (root === undefined) return;
        const scope = forumCategoryScope(categories, root.id);
        expect(new Set(scope)).toEqual(naiveScope(categories, root.id));
        // Each id once, the root first.
        expect(scope).toHaveLength(new Set(scope).size);
        expect(scope[0]).toBe(root.id);
      }),
    );
  });

  it('keeps a root the taxonomy no longer resolves, so its threads still show', () => {
    expect(forumCategoryScope([{ id: ID(1), parentId: null }], ID(9))).toEqual([ID(9)]);
  });

  it('includes a grandchild — Restaurants shows the thread filed under Italian › Pizza', () => {
    const tree = [
      { id: ID(1), parentId: null },
      { id: ID(2), parentId: ID(1) },
      { id: ID(3), parentId: ID(2) },
      { id: ID(4), parentId: null },
    ];
    expect(forumCategoryScope(tree, ID(1)).toSorted()).toEqual([ID(1), ID(2), ID(3)]);
    expect(forumCategoryScope(tree, ID(2)).toSorted()).toEqual([ID(2), ID(3)]);
  });

  it('terminates on a cycle the taxonomy would have refused', () => {
    const cycle = [
      { id: ID(1), parentId: ID(2) },
      { id: ID(2), parentId: ID(1) },
    ];
    expect(forumCategoryScope(cycle, ID(1)).toSorted()).toEqual([ID(1), ID(2)]);
  });
});

describe('forumThreadListed', () => {
  it('lists a published thread, and a tombstone only while replies hang off it', () => {
    for (const status of COMMUNITY_POST_STATUSES) {
      for (const replyCount of [0, 1, 7]) {
        expect(forumThreadListed({ status, replyCount })).toBe(
          status === 'published' || replyCount > 0,
        );
      }
    }
  });
});

describe('forumThreadOpen', () => {
  it('opens only a published, unlocked thread — a lock binds everybody', () => {
    for (const status of COMMUNITY_POST_STATUSES) {
      for (const locked of [false, true]) {
        expect(forumThreadOpen({ status, locked })).toBe(status === 'published' && !locked);
      }
    }
  });
});

describe('the wire shapes', () => {
  it('sorts by activity, newest or replies — nothing is liked, so there is no top', () => {
    expect(FORUM_SORTS).toEqual(['activity', 'newest', 'most_replies']);
  });

  it('refuses a thread without a city or a category', () => {
    const base = { cityId: ID(1), categoryId: ID(2), title: 'Best tacos?', body: 'Anyone?' };
    expect(ForumThreadWriteSchema.safeParse(base).success).toBe(true);
    const { cityId: _city, ...noCity } = base;
    expect(ForumThreadWriteSchema.safeParse(noCity).success).toBe(false);
    const { categoryId: _category, ...noCategory } = base;
    expect(ForumThreadWriteSchema.safeParse(noCategory).success).toBe(false);
  });

  it('does not let an edit move a thread between boards (q697)', () => {
    expect(ForumThreadUpdateSchema.safeParse({ title: 'Better title' }).success).toBe(true);
    expect(ForumThreadUpdateSchema.safeParse({ cityId: ID(3) }).success).toBe(false);
    expect(ForumThreadUpdateSchema.safeParse({}).success).toBe(false);
  });

  it('is strict, so a mapper that drifts fails the parse (P51)', () => {
    const thread = {
      id: ID(1),
      city: { id: ID(2), name: 'Austin', slug: 'austin' },
      category: null,
      author: null,
      title: null,
      body: null,
      status: 'deleted',
      locked: false,
      replyCount: 2,
      canEdit: false,
      canDelete: false,
      canReply: false,
      canReport: false,
      lastActivityAt: '2026-09-25T10:00:00.000Z',
      editedAt: null,
      createdAt: '2026-09-25T09:00:00.000Z',
    };
    expect(ForumThreadSchema.safeParse(thread).success).toBe(true);
    expect(ForumThreadSchema.safeParse({ ...thread, likeCount: 0 }).success).toBe(false);
  });
});

describe('the config rows', () => {
  it('ship defaults their own schema accepts', () => {
    const limits = CONFIG_KEYS.find((definition) => definition.key === 'forum.limits');
    expect(limits).toBeDefined();
    expect(ForumLimitsSchema.safeParse(limits?.default).success).toBe(true);
    const sort = CONFIG_KEYS.find((definition) => definition.key === 'forum.default_sort');
    expect(sort?.default).toBe('activity');
  });
});

/* ------------------------------------------------ what a surface says (P88e) */

describe('forumRefusalOf', () => {
  it('names each refusal the API raises by its status and reason', () => {
    expect(forumRefusalOf(403, 'flag')).toBe('flag');
    expect(forumRefusalOf(403, 'quota')).toBe('quota');
    expect(forumRefusalOf(403, 'not_author')).toBe('not_author');
    expect(forumRefusalOf(403, 'own_post')).toBe('own_post');
    expect(forumRefusalOf(409, 'locked')).toBe('locked');
    expect(forumRefusalOf(410, undefined)).toBe('gone');
    expect(forumRefusalOf(404, undefined)).toBe('not_found');
    expect(forumRefusalOf(422, 'invalid')).toBe('invalid');
    expect(forumRefusalOf(429, 'throttled')).toBe('throttled');
  });

  it('never guesses a 403 it does not recognise to be the flag', () => {
    // A CSRF refusal or a suspended account is a 403 too; calling it "the
    // forum is closed" would send somebody away from a forum that is open.
    expect(forumRefusalOf(403, undefined)).toBe('other');
    expect(forumRefusalOf(403, 'plan')).toBe('other');
    expect(forumRefusalOf(409, 'conflict')).toBe('other');
    expect(forumRefusalOf(500, 'flag')).toBe('other');
    expect(forumRefusalOf(503, undefined)).toBe('other');
  });

  it('answers only from its closed list', () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 599 }), fc.option(fc.string()), (status, reason) =>
        (FORUM_REFUSALS as readonly string[]).includes(forumRefusalOf(status, reason ?? undefined)),
      ),
    );
  });
});

describe('forumQuotaOf', () => {
  it('reads the quota the API writes, ignoring fields it may add', () => {
    expect(
      forumQuotaOf({ reason: 'quota', max: 5, resetsAt: '2026-09-26T10:00:00.000Z', extra: 1 }),
    ).toEqual({ reason: 'quota', max: 5, resetsAt: '2026-09-26T10:00:00.000Z' });
  });

  it('is undefined for any other refusal', () => {
    expect(forumQuotaOf({ reason: 'flag' })).toBeUndefined();
    expect(forumQuotaOf(undefined)).toBeUndefined();
    expect(forumQuotaOf({ reason: 'quota', max: 5 })).toBeUndefined();
  });
});

describe('detailFieldErrorsOf', () => {
  it('turns the forum 422 fields into platform field errors', () => {
    expect(
      detailFieldErrorsOf({
        reason: 'invalid',
        fieldErrors: [
          { field: 'cityId', code: 'unsupported', message: 'Not a city JEIGER supports.' },
          { field: 'title', message: 'Too long.' },
          { code: 'x' },
          'nonsense',
        ],
      }),
    ).toEqual([
      { path: 'cityId', code: 'unsupported', message: 'Not a city JEIGER supports.' },
      { path: 'title', code: 'invalid', message: 'Too long.' },
    ]);
    expect(detailFieldErrorsOf(undefined)).toEqual([]);
  });
});

describe('forumComposerState', () => {
  it('says closed whenever the flag is off, signed in or not', () => {
    expect(forumComposerState({ open: false, canPost: false })).toBe('closed');
    expect(forumComposerState({ open: true, canPost: false })).toBe('signIn');
    expect(forumComposerState({ open: true, canPost: true })).toBe('post');
  });
});

describe('forumReplyBox', () => {
  const thread = { canReply: false, status: 'published', locked: false } as const;
  const open = { open: true, canPost: true };
  const signedOut = { open: true, canPost: false };
  const closed = { open: false, canPost: false };

  it('draws the box whenever the API said the viewer may reply', () => {
    expect(forumReplyBox({ ...thread, canReply: true }, closed)).toBe('reply');
  });

  it('names what is true for everybody before what signing in would change', () => {
    expect(forumReplyBox({ ...thread, status: 'deleted' }, signedOut)).toBe('gone');
    expect(forumReplyBox({ ...thread, status: 'removed', locked: true }, open)).toBe('gone');
    expect(forumReplyBox({ ...thread, locked: true }, signedOut)).toBe('locked');
    expect(forumReplyBox(thread, closed)).toBe('closed');
    expect(forumReplyBox(thread, signedOut)).toBe('signIn');
  });

  it('never offers a form the API has refused', () => {
    // Rules say open and signed in, the thread says no: the flags cache
    // disagreed for a moment. The API decides.
    expect(forumReplyBox(thread, open)).toBe('closed');
  });

  it('asks for a sign-in only when signing in is what is missing', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.constantFrom(...COMMUNITY_POST_STATUSES),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (canReply, status, locked, isOpen, canPost) => {
          const box = forumReplyBox(
            { canReply, status, locked },
            { open: isOpen, canPost: isOpen && canPost },
          );
          if (box !== 'signIn') return true;
          return status === 'published' && !locked && isOpen && !canPost && !canReply;
        },
      ),
    );
  });
});

describe('forumThreadPath', () => {
  it('is the board path and the id', () => {
    expect(forumThreadPath(ID(7))).toBe(`/talk/${ID(7)}`);
  });
});

/*
 * P88g · the two rules the phone became the second surface to apply. Moved
 * from `apps/web`, so they are held here rather than in either app.
 */

describe('forumCategoryOptions', () => {
  it('puts each parent before its children, siblings by name, indented by depth', () => {
    const options = forumCategoryOptions([
      { id: ID(3), name: 'Pizza', parentId: ID(1) },
      { id: ID(1), name: 'Restaurants', parentId: null },
      { id: ID(2), name: 'Bars', parentId: null },
      { id: ID(4), name: 'Italian', parentId: ID(1) },
    ]);
    expect(options.map((option) => [option.name, option.depth])).toEqual([
      ['Bars', 0],
      ['Restaurants', 0],
      ['Italian', 1],
      ['Pizza', 1],
    ]);
    // Non-breaking spaces: a plain space collapses in an <option> and a native row alike.
    expect(forumCategoryOptionLabel(options[2]!)).toBe('  Italian');
  });

  it('offers every category exactly once, whatever the forest (cycles and orphans included)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.integer({ min: 0, max: 30 }), fc.option(fc.integer({ min: 0, max: 35 }))),
          {
            maxLength: 30,
          },
        ),
        (rows) => {
          const seen = new Set<number>();
          const categories = rows.flatMap(([id, parent]) => {
            if (seen.has(id)) return [];
            seen.add(id);
            return [
              { id: ID(id), name: `c${String(id)}`, parentId: parent === null ? null : ID(parent) },
            ];
          });
          const options = forumCategoryOptions(categories);
          const ids = options.map((option) => option.id);
          expect(new Set(ids).size).toBe(ids.length);
          expect(ids.toSorted()).toEqual(categories.map((category) => category.id).toSorted());
          // A child is never offered before its parent when the parent is in the list.
          const position = new Map(ids.map((id, index) => [id, index]));
          for (const category of categories) {
            if (category.parentId === null || category.parentId === category.id) continue;
            const parentAt = position.get(category.parentId);
            const childAt = position.get(category.id);
            const option = options[childAt!]!;
            if (parentAt !== undefined && option.depth > 0) expect(parentAt).toBeLessThan(childAt!);
          }
        },
      ),
    );
  });
});

describe('forumReportNoteRequired', () => {
  const reasons = [
    { key: 'spam', requiresNote: false },
    { key: 'other', requiresNote: true },
  ];

  it('requires a note when nothing is catalogued, because the note is the whole report', () => {
    expect(forumReportNoteRequired([], 'other')).toBe(true);
    expect(forumReportNoteRequired([], '')).toBe(true);
  });

  it("follows the chosen reason's own flag", () => {
    expect(forumReportNoteRequired(reasons, 'spam')).toBe(false);
    expect(forumReportNoteRequired(reasons, 'other')).toBe(true);
  });

  it('requires one for a choice the list does not hold', () => {
    expect(forumReportNoteRequired(reasons, 'gone')).toBe(true);
  });
});
