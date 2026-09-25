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
  forumCategoryScope,
  forumThreadListed,
  forumThreadOpen,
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
