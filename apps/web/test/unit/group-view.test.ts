/**
 * `lib/group-view.ts` — what is still web's own after P56.
 *
 * `joinStateOf` and the rest moved to `@jeiger/contracts` when `apps/mobile`
 * grew the same group screen; `packages/contracts/test/group-membership.test.ts`
 * owns them now. Left here: the tab href, the `FormData` reader (a DOM type,
 * which is why it did not move), and a check that the decisions the pages
 * import still arrive through this module.
 */

import { describe, expect, it } from 'vitest';
import type { GroupMember, GroupViewer } from '@jeiger/contracts';

import {
  answersFromEntries,
  GROUP_TABS,
  groupTabHref,
  isHidden,
  joinLabelKey,
  joinStateOf,
  mayTakePart,
  roleMessageKey,
} from '@/lib/group-view';

const QUESTION = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

const viewer = (status: GroupMember['status']): GroupViewer => ({
  relation: 'outsider',
  membership: {
    id: QUESTION,
    groupId: QUESTION,
    userId: QUESTION,
    displayName: null,
    status,
    customTitle: null,
    roles: [],
    joinedAt: null,
    lastActiveAt: null,
    createdAt: '2026-09-14T10:00:00.000Z',
  },
});

describe('routes', () => {
  it('builds tab hrefs with the slug encoded, for every catalogued tab', () => {
    expect(groupTabHref('running-club', 'about')).toBe('/groups/running-club');
    expect(groupTabHref('a b', 'discussions')).toBe('/groups/a%20b/discussions');
    for (const tab of GROUP_TABS) expect(groupTabHref('x', tab)).toMatch(/^\/groups\/x/u);
  });
});

describe('the join form', () => {
  it('collects answers by question id and drops blanks and other fields', () => {
    expect(
      answersFromEntries([
        [`answer:${QUESTION}`, '  Because bread  '],
        ['answer:blank', '   '],
        ['groupId', QUESTION],
        ['_csrf', 'token'],
      ]),
    ).toEqual({ [QUESTION]: 'Because bread' });
  });
});

describe('the re-exported decisions the pages use', () => {
  it('still tells a pending request from never having asked, and a banned person from both', () => {
    const approved = { status: 'approved' } as const;
    expect(joinStateOf(approved, viewer('pending'), true)).toBe('pending');
    expect(joinStateOf(approved, viewer('left'), true)).toBe('can_join');
    expect(joinStateOf(approved, viewer('banned'), true)).toBe('banned');
    expect(joinStateOf(approved, null, false)).toBe('sign_in');
  });

  it('still follows the group’s policy, its hidden sections and its role keys', () => {
    expect(joinLabelKey('approval')).toBe('askToJoin');
    expect(isHidden({ hiddenForViewer: ['member_list'] }, 'member_list')).toBe(true);
    expect(mayTakePart('member')).toBe(true);
    expect(roleMessageKey('group.event_host')).toBe('event_host');
  });
});
