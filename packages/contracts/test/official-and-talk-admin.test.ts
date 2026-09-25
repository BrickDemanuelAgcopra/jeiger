/**
 * P88f · the official kind's helpers and Content ▸ Talk's admin envelopes.
 *
 * The envelopes are `.strict()` because the console parses every response it
 * renders (P51): a field the API adds or drops fails the parse loudly, which
 * is the point.
 */

import { describe, expect, it } from 'vitest';

import {
  AdminForumDecisionSchema,
  AdminForumReplyPageSchema,
  AdminForumSettingsSchema,
  AdminForumThreadPageSchema,
  CONSUMER_CREATABLE_EVENT_TYPES,
  CREATABLE_EVENT_TYPES,
  EVENT_TYPES,
  OFFICIAL_EVENT_TYPE,
  isOfficialEventType,
} from '../src/index.js';

const ID = '6c9f0f35-1a8d-4c4a-9f0b-2f7f0a3b9a11';
const AT = '2026-09-25T10:00:00.000Z';

describe('the official kind', () => {
  it('is `community`, and nothing else is official', () => {
    expect(OFFICIAL_EVENT_TYPE).toBe('community');
    expect(EVENT_TYPES.filter((type) => isOfficialEventType(type))).toEqual(['community']);
  });

  it('is creatable, but not by a consumer', () => {
    expect(CREATABLE_EVENT_TYPES).toContain(OFFICIAL_EVENT_TYPE);
    expect(CONSUMER_CREATABLE_EVENT_TYPES).not.toContain(OFFICIAL_EVENT_TYPE);
    expect(CONSUMER_CREATABLE_EVENT_TYPES).not.toContain('template');
    expect(CONSUMER_CREATABLE_EVENT_TYPES).toHaveLength(CREATABLE_EVENT_TYPES.length - 1);
  });
});

describe('Content ▸ Talk’s envelopes', () => {
  const thread = {
    id: ID,
    cityId: ID,
    categoryId: ID,
    authorId: null,
    title: null,
    body: null,
    status: 'removed',
    locked: false,
    replyCount: 2,
    removalReason: 'Hate speech',
    lastActivityAt: AT,
    createdAt: AT,
  };
  const reply = {
    id: ID,
    threadId: ID,
    authorId: ID,
    body: 'Fair point.',
    status: 'published',
    removalReason: null,
    createdAt: AT,
  };

  it('parses the pages the admin routes answer, and refuses a drifted one', () => {
    expect(AdminForumThreadPageSchema.parse({ items: [thread], total: 1 }).items).toHaveLength(1);
    expect(AdminForumReplyPageSchema.parse({ items: [reply], total: 1 }).total).toBe(1);
    expect(
      AdminForumThreadPageSchema.safeParse({ items: [{ ...thread, extra: 1 }], total: 1 }).success,
    ).toBe(false);
  });

  it('parses the settings read, with its editors as API routes', () => {
    const settings = {
      limits: { threadsPerDay: 5, repliesPerDay: 50, titleMax: 80, bodyMax: 400, replyMax: 300 },
      defaultSort: 'activity',
      flagKeys: ['talk_forum'],
      editors: {
        'forum.*': '/admin/config',
        talk_forum: '/admin/flags',
        categories: '/admin/categories',
        cities: '/admin/locations',
      },
    };
    expect(AdminForumSettingsSchema.parse(settings)).toEqual(settings);
    expect(AdminForumSettingsSchema.safeParse({ ...settings, defaultSort: 'top' }).success).toBe(
      false,
    );
  });

  it('parses a decision', () => {
    expect(AdminForumDecisionSchema.parse({ applied: false })).toEqual({ applied: false });
  });
});
