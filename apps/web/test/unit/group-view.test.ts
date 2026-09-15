/**
 * `lib/group-view.ts` — which join control a group page draws, and how a hidden
 * section and a form's answers are read (P51 · `GRP-2`).
 */

import { describe, expect, it } from 'vitest';
import type { GroupMember, GroupViewer } from '@jeiger/contracts';

import {
  answersFromEntries,
  groupTabHref,
  isHidden,
  joinLabelKey,
  joinStateOf,
  mayTakePart,
  roleMessageKey,
} from '@/lib/group-view';

const QUESTION = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

const member = (status: GroupMember['status']): GroupMember => ({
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
});

const outsider = (status: GroupMember['status'] | null): GroupViewer => ({
  relation: 'outsider',
  membership: status === null ? null : member(status),
});

const approved = { status: 'approved' } as const;

describe('joinStateOf', () => {
  it('asks a visitor to sign in, and tells them nothing about a group that is not live', () => {
    expect(joinStateOf(approved, null, false)).toBe('sign_in');
    expect(joinStateOf({ status: 'closed' }, null, false)).toBe('closed');
  });

  it('tells a pending request from never having asked — both are outsiders', () => {
    expect(joinStateOf(approved, outsider('pending'), true)).toBe('pending');
    expect(joinStateOf(approved, outsider(null), true)).toBe('can_join');
  });

  it('lets somebody who left or was removed ask again, and a banned person not', () => {
    expect(joinStateOf(approved, outsider('left'), true)).toBe('can_join');
    expect(joinStateOf(approved, outsider('removed'), true)).toBe('can_join');
    expect(joinStateOf(approved, outsider('banned'), true)).toBe('banned');
  });

  it('shows a member the way out, and an organizer no join control at all', () => {
    expect(joinStateOf(approved, { relation: 'member', membership: member('active') }, true)).toBe(
      'member',
    );
    // An organizer of a pending group still sees their own group, and is not
    // told it is closed to them.
    expect(
      joinStateOf({ status: 'pending' }, { relation: 'organizer', membership: null }, true),
    ).toBe('organizer');
  });

  it('offers no join on a group that is not approved', () => {
    expect(joinStateOf({ status: 'suspended' }, outsider(null), true)).toBe('closed');
  });

  it('lets only members and organizers take part in discussions', () => {
    expect(mayTakePart('member')).toBe(true);
    expect(mayTakePart('organizer')).toBe(true);
    for (const state of ['pending', 'can_join', 'sign_in', 'banned', 'closed'] as const) {
      expect(mayTakePart(state)).toBe(false);
    }
  });
});

describe('the rest of the page', () => {
  it('labels the submit by the group’s policy, not the viewer’s choice', () => {
    expect(joinLabelKey('open')).toBe('join');
    expect(joinLabelKey('approval')).toBe('askToJoin');
  });

  it('reads a hidden section off hiddenForViewer', () => {
    expect(isHidden({ hiddenForViewer: ['member_list'] }, 'member_list')).toBe(true);
    expect(isHidden({ hiddenForViewer: ['member_list'] }, 'discussions')).toBe(false);
  });

  it('builds tab hrefs with the slug encoded', () => {
    expect(groupTabHref('running-club', 'about')).toBe('/groups/running-club');
    expect(groupTabHref('a b', 'discussions')).toBe('/groups/a%20b/discussions');
  });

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

  it('names a known role and nothing else', () => {
    expect(roleMessageKey('group.event_host')).toBe('event_host');
    expect(roleMessageKey('business.owner')).toBeNull();
  });
});
