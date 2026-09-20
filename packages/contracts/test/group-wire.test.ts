/**
 * P51's wire and form schemas for groups (`GRP-1`..`GRP-4`).
 *
 * The wire half is asserted against a payload shaped exactly like
 * `toGroupResponse` builds it, because the schema it replaced described the
 * row rather than the response and parsed nothing the API sent.
 */

import { describe, expect, it } from 'vitest';

import {
  GroupCreateInputSchema,
  GroupEventSummarySchema,
  GroupJoinInputSchema,
  GroupMemberSchema,
  GroupPrivacyInputSchema,
  GroupQuestionsInputSchema,
  GroupSchema,
  GroupViewerSchema,
  GROUP_QUESTIONS_CEILING,
  MemberStatusInputSchema,
  MyGroupsSchema,
  OrganizerGrantInputSchema,
} from '../src/index.js';

const ID = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const NOW = '2026-09-14T10:00:00.000Z';

const wireGroup = {
  id: ID,
  slug: 'running-club',
  name: 'Running club',
  description: null,
  coverMediaId: null,
  // P82b · §25 rows 4 and 5. `toGroupResponse` always sends all three: the
  // branding pair is the *rendering* (an organizer gets the stored columns,
  // everyone else gets them only while `upgrades.branding` holds), and
  // `sponsors` is the approved strip in the organizer's order.
  logoMediaId: null,
  websiteUrl: null,
  sponsors: [],
  upgrades: { branding: false, sponsors: false },
  categoryId: null,
  locationId: null,
  currency: 'GBP',
  topicIds: [],
  socialLinks: [{ label: 'Site', url: 'https://example.test' }],
  status: 'approved',
  visibility: 'private',
  privacyLocked: true,
  membershipPolicy: 'approval',
  photoRequired: false,
  primaryOrganizerId: OTHER,
  memberCount: null,
  hiddenForViewer: ['member_list', 'descriptions'],
  createdAt: NOW,
  updatedAt: NOW,
};

const wireMember = {
  id: OTHER,
  groupId: ID,
  userId: OTHER,
  displayName: 'Ada',
  status: 'pending',
  customTitle: null,
  roles: [],
  joinedAt: null,
  lastActiveAt: null,
  createdAt: NOW,
};

describe('GroupSchema is the response, not the row', () => {
  it('parses what toGroupResponse sends, including a withheld member count', () => {
    expect(GroupSchema.parse(wireGroup).memberCount).toBeNull();
  });

  it('refuses the old row-shaped privacy object', () => {
    const { visibility: _visibility, privacyLocked: _locked, ...rest } = wireGroup;
    const rowShaped = { ...rest, privacy: { visibility: 'public', hidden: [], locked: false } };
    expect(GroupSchema.safeParse(rowShaped).success).toBe(false);
  });
});

describe('members and the viewer', () => {
  it('carries answers only when present', () => {
    expect(GroupMemberSchema.parse(wireMember).answers).toBeUndefined();
    expect(GroupMemberSchema.parse({ ...wireMember, answers: { [ID]: 'Yes' } }).answers).toEqual({
      [ID]: 'Yes',
    });
  });

  it('tells a pending request from no membership at all', () => {
    const pending = GroupViewerSchema.parse({ relation: 'outsider', membership: wireMember });
    const none = GroupViewerSchema.parse({ relation: 'outsider', membership: null });
    expect(pending.membership?.status).toBe('pending');
    expect(none.membership).toBeNull();
  });

  it('parses the organizer console source', () => {
    const parsed = MyGroupsSchema.parse({
      items: [
        {
          id: ID,
          slug: 'running-club',
          name: 'Running club',
          status: 'pending',
          visibility: 'public',
          memberCount: 1,
          roles: ['group.primary_organizer'],
          permissions: ['permission.group.edit'],
        },
      ],
    });
    expect(parsed.items[0]?.permissions).toContain('permission.group.edit');
  });
});

describe('form inputs', () => {
  it('requires a policy and the photo requirement on create', () => {
    expect(GroupCreateInputSchema.safeParse({ name: 'Club' }).success).toBe(false);
    expect(
      GroupCreateInputSchema.safeParse({
        name: 'Club',
        membershipPolicy: 'open',
        photoRequired: false,
      }).success,
    ).toBe(true);
  });

  it('keys join answers by question id', () => {
    expect(GroupJoinInputSchema.safeParse({ answers: { [ID]: 'Hi' } }).success).toBe(true);
    expect(GroupJoinInputSchema.safeParse({ answers: { 'not-an-id': 'Hi' } }).success).toBe(false);
  });

  it('bounds the questions form by the engineering ceiling only', () => {
    const many = Array.from({ length: GROUP_QUESTIONS_CEILING + 1 }, () => ({
      prompt: 'Why?',
      required: false,
    }));
    expect(GroupQuestionsInputSchema.safeParse({ questions: many }).success).toBe(false);
    expect(GroupQuestionsInputSchema.safeParse({ questions: many.slice(0, 6) }).success).toBe(true);
  });

  it('accepts only the three status changes and the four assignable roles', () => {
    expect(MemberStatusInputSchema.safeParse({ userId: ID, status: 'left' }).success).toBe(false);
    expect(MemberStatusInputSchema.safeParse({ userId: ID, status: 'banned' }).success).toBe(true);
    expect(
      OrganizerGrantInputSchema.safeParse({ userId: ID, role: 'group.primary_organizer' }).success,
    ).toBe(false);
    expect(
      OrganizerGrantInputSchema.safeParse({ userId: ID, role: 'group.event_host' }).success,
    ).toBe(true);
  });

  it('refuses a hidden section outside §10’s five', () => {
    expect(
      GroupPrivacyInputSchema.safeParse({ visibility: 'private', hidden: ['photos'] }).success,
    ).toBe(false);
  });
});

describe('a group event summary', () => {
  it('carries no per-viewer value', () => {
    const shape = Object.keys(GroupEventSummarySchema.shape);
    expect(shape).not.toContain('online');
    expect(shape).not.toContain('address');
  });
});
