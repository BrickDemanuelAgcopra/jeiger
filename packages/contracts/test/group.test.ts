/**
 * The group vocabulary and the four rules that are decisions rather than shapes
 * (`GRP-1`, `GRP-2`, `GRP-3`).
 *
 * Three of P42's four acceptance criteria live here rather than in `apps/api`,
 * for the reason the hours engine and the duplicate scorer do: the decision is
 * pure, and the service around it does nothing but fetch rows and read the
 * numbers out of `config`.
 *
 * What each block is pinning:
 *
 * - **The approval state machine** — exhaustively, over the whole product of
 *   states. A table-driven implementation is only worth having if the test
 *   walks the table, so this one asserts every one of the thirty-six pairs
 *   rather than the half-dozen a reader would think to write down.
 * - **Privacy** — that a private group is *not indexable*, which is the
 *   acceptance criterion "private group excluded from index" stated at its
 *   source; and that the hide options bite on outsiders and on nobody else.
 * - **Slug rules** — that shape is reported before length, and that an empty
 *   reserved list reserves nothing.
 * - **Duplicate scoring** — that name and proximity are a *conjunction*, and
 *   that two groups with no pins are not treated as being in the same place.
 */

import { describe, expect, it } from 'vitest';

import {
  ASSIGNABLE_GROUP_ROLES,
  canTransitionGroup,
  GROUP_HIDDEN_SECTIONS,
  GROUP_MEMBER_STATUSES,
  GROUP_STATUS_TRANSITIONS,
  GROUP_STATUSES,
  GroupAllowedDomainsSchema,
  GroupDuplicateThresholdsSchema,
  GroupSlugRulesSchema,
  groupSlugProblem,
  groupVisibilityFor,
  isAssignableGroupRole,
  isGroupLinkAllowed,
  isGroupSlugValid,
  PRIMARY_ORGANIZER_ROLE,
  PUBLIC_GROUP_STATUSES,
  scoreGroupDuplicate,
  strongestGroupDuplicate,
  type GroupStatus,
} from '../src/index.js';

const SLUG_RULES = GroupSlugRulesSchema.parse({ minLength: 3, maxLength: 80, reserved: [] });
const THRESHOLDS = GroupDuplicateThresholdsSchema.parse({
  nameSimilarity: 0.9,
  distanceM: 25_000,
  reviewScore: 0.9,
});

describe('the approval state machine (GRP-1)', () => {
  /**
   * Every legal move, written out independently of the table so the test is a
   * second statement of the rule rather than a restatement of the code.
   *
   * Feature map §10: "pending → approved/rejected"; "close/restore/delete".
   * `ENFORCEMENT_ACTIONS` adds `suspend_group` and `close_group`.
   */
  const ALLOWED: ReadonlyArray<readonly [GroupStatus, GroupStatus]> = [
    ['pending', 'approved'],
    ['pending', 'rejected'],
    ['pending', 'deleted'],
    ['approved', 'closed'],
    ['approved', 'suspended'],
    ['approved', 'deleted'],
    ['closed', 'approved'],
    ['closed', 'suspended'],
    ['closed', 'deleted'],
    ['suspended', 'approved'],
    ['suspended', 'deleted'],
  ];

  it('allows exactly the eleven documented transitions and refuses the other twenty-five', () => {
    const allowed = new Set(ALLOWED.map(([from, to]) => `${from}->${to}`));

    for (const from of GROUP_STATUSES) {
      for (const to of GROUP_STATUSES) {
        expect({ from, to, can: canTransitionGroup(from, to) }).toEqual({
          from,
          to,
          can: allowed.has(`${from}->${to}`),
        });
      }
    }
  });

  it('treats a rejection and a deletion as terminal', () => {
    // Both are "create a new group". A reversed rejection would leave a
    // decision note attached to a live group; a reversed deletion would
    // resurrect a URL somebody was told was gone.
    expect(GROUP_STATUS_TRANSITIONS.rejected).toEqual([]);
    expect(GROUP_STATUS_TRANSITIONS.deleted).toEqual([]);
  });

  it('never lets a group move to the state it is already in', () => {
    for (const status of GROUP_STATUSES) {
      expect(canTransitionGroup(status, status)).toBe(false);
    }
  });

  it('offers restore out of closed but not out of rejected', () => {
    // §10 pairs "close" with "restore" and pairs nothing with "reject".
    expect(canTransitionGroup('closed', 'approved')).toBe(true);
    expect(canTransitionGroup('rejected', 'approved')).toBe(false);
  });
});

describe('privacy (GRP-2)', () => {
  const approvedPublic = { status: 'approved' as const, visibility: 'public' as const, hidden: [] };
  const approvedPrivate = {
    status: 'approved' as const,
    visibility: 'private' as const,
    hidden: [...GROUP_HIDDEN_SECTIONS],
  };

  it('excludes a private group from the index — P42’s acceptance criterion', () => {
    expect(groupVisibilityFor(approvedPublic, 'outsider').indexable).toBe(true);
    expect(groupVisibilityFor(approvedPrivate, 'outsider').indexable).toBe(false);
    // The answer does not depend on who is asking: an index is not a viewer.
    expect(groupVisibilityFor(approvedPrivate, 'organizer').indexable).toBe(false);
    expect(groupVisibilityFor(approvedPrivate, 'member').indexable).toBe(false);
  });

  it('excludes every group that is not approved from the index', () => {
    for (const status of GROUP_STATUSES) {
      expect(groupVisibilityFor({ ...approvedPublic, status }, 'outsider').indexable).toBe(
        PUBLIC_GROUP_STATUSES.includes(status),
      );
    }
  });

  it('hides the configured sections from an outsider and from nobody else', () => {
    // A member of a private group is inside it; hiding the member list from the
    // members would make the setting useless rather than private.
    expect(groupVisibilityFor(approvedPrivate, 'outsider').hidden).toEqual([
      ...GROUP_HIDDEN_SECTIONS,
    ]);
    expect(groupVisibilityFor(approvedPrivate, 'member').hidden).toEqual([]);
    expect(groupVisibilityFor(approvedPrivate, 'organizer').hidden).toEqual([]);
  });

  it('ignores the hide flags while the group is public', () => {
    const publicWithFlags = { ...approvedPublic, hidden: [...GROUP_HIDDEN_SECTIONS] };
    expect(groupVisibilityFor(publicWithFlags, 'outsider').hidden).toEqual([]);
  });

  it('makes a group that is not approved a 404 for everyone but its organizers', () => {
    for (const status of ['pending', 'rejected', 'closed', 'suspended'] as const) {
      const group = { ...approvedPublic, status };
      expect(groupVisibilityFor(group, 'outsider').canSee).toBe(false);
      expect(groupVisibilityFor(group, 'member').canSee).toBe(false);
      expect(groupVisibilityFor(group, 'organizer').canSee).toBe(true);
    }
  });

  it('hides a deleted group even from its organizers', () => {
    expect(groupVisibilityFor({ ...approvedPublic, status: 'deleted' }, 'organizer').canSee).toBe(
      false,
    );
  });
});

describe('slug rules (GRP-1)', () => {
  it('reports the shape before the length', () => {
    // Somebody who typed "My Group!" is told the characters are wrong rather
    // than that it is one character too long.
    expect(groupSlugProblem('My Group!', SLUG_RULES)).toBe('malformed');
    expect(groupSlugProblem('-leading', SLUG_RULES)).toBe('malformed');
    expect(groupSlugProblem('ok', SLUG_RULES)).toBe('too_short');
    expect(groupSlugProblem('a'.repeat(81), SLUG_RULES)).toBe('too_long');
  });

  it('reserves nothing when the list is empty, and exactly the list otherwise', () => {
    expect(isGroupSlugValid('admin', SLUG_RULES)).toBe(true);

    const withReserved = GroupSlugRulesSchema.parse({ ...SLUG_RULES, reserved: ['admin'] });
    expect(groupSlugProblem('admin', withReserved)).toBe('reserved');
    expect(groupSlugProblem('admins', withReserved)).toBeUndefined();
  });

  it('refuses a rule set whose maximum is below its minimum', () => {
    expect(
      GroupSlugRulesSchema.safeParse({ minLength: 10, maxLength: 4, reserved: [] }).success,
    ).toBe(false);
  });
});

describe('the allowed-domain policy (feature map §10)', () => {
  const httpsAnywhere = GroupAllowedDomainsSchema.parse({ schemes: ['https'], hosts: [] });
  const httpsOneHost = GroupAllowedDomainsSchema.parse({
    schemes: ['https'],
    hosts: ['example.test'],
  });

  it('treats an empty host list as unrestricted', () => {
    expect(isGroupLinkAllowed('https://anything.test/x', httpsAnywhere)).toBe(true);
  });

  it('refuses a scheme the policy does not name', () => {
    expect(isGroupLinkAllowed('http://example.test', httpsOneHost)).toBe(false);
    expect(isGroupLinkAllowed('javascript:alert(1)', httpsAnywhere)).toBe(false);
  });

  it('allows a subdomain of an allowed host and nothing that merely ends the same way', () => {
    expect(isGroupLinkAllowed('https://www.example.test/p', httpsOneHost)).toBe(true);
    expect(isGroupLinkAllowed('https://notexample.test/p', httpsOneHost)).toBe(false);
  });

  it('compares the host a browser would navigate to, not the one a pattern would find', () => {
    // `https://example.test@evil.test/` reads as "allowed host" to a substring
    // match and navigates to `evil.test` — `example.test` is userinfo. This is
    // the whole reason the check parses rather than matches.
    expect(isGroupLinkAllowed('https://example.test@evil.test/', httpsOneHost)).toBe(false);
    // And the reverse: userinfo naming something else does not disqualify a
    // host that really is allowed.
    expect(isGroupLinkAllowed('https://evil.test@example.test/', httpsOneHost)).toBe(true);
  });

  it('refuses anything that does not parse', () => {
    expect(isGroupLinkAllowed('not a url', httpsAnywhere)).toBe(false);
  });
});

describe('duplicate detection (feature map §10)', () => {
  const berlin = { latitude: 52.52, longitude: 13.405 };
  const nearBerlin = { latitude: 52.6, longitude: 13.5 };
  const tokyo = { latitude: 35.68, longitude: 139.69 };

  it('flags a near-identical name in the same catchment', () => {
    const score = scoreGroupDuplicate(
      { name: 'Berlin Bouldering', coordinates: berlin },
      { name: 'Berlin Bouldering', coordinates: nearBerlin },
      THRESHOLDS,
    );
    expect(score.verdict).toBe('review');
    expect(score.score).toBe(1);
  });

  it('does not flag the same name in another country', () => {
    const score = scoreGroupDuplicate(
      { name: 'Berlin Bouldering', coordinates: berlin },
      { name: 'Berlin Bouldering', coordinates: tokyo },
      THRESHOLDS,
    );
    expect(score.verdict).toBe('distinct');
    expect(score.score).toBe(0);
    // The signals still say why, so a reviewer looking at the raw record can see
    // that the names matched and the places did not.
    expect(score.signals.nameSimilarity).toBe(1);
    expect(score.signals.distanceM).toBeGreaterThan(THRESHOLDS.distanceM);
  });

  it('does not flag two unrelated groups meeting in one city', () => {
    const score = scoreGroupDuplicate(
      { name: 'Berlin Bouldering', coordinates: berlin },
      { name: 'Kreuzberg Book Club', coordinates: nearBerlin },
      THRESHOLDS,
    );
    expect(score.verdict).toBe('distinct');
  });

  it('treats a missing pin as unknown rather than as near', () => {
    // Two same-named online groups are not evidence of a duplicate, and pairing
    // every one against every other would be a queue nobody reads.
    const score = scoreGroupDuplicate(
      { name: 'Book Club', coordinates: null },
      { name: 'Book Club', coordinates: null },
      THRESHOLDS,
    );
    expect(score.signals.distanceM).toBeNull();
    expect(score.verdict).toBe('distinct');
  });

  it('picks the strongest of several matches and nothing when none reached review', () => {
    const weak = scoreGroupDuplicate(
      { name: 'Berlin Bouldering', coordinates: berlin },
      { name: 'Berlin Bouldering Club', coordinates: nearBerlin },
      THRESHOLDS,
    );
    const strong = scoreGroupDuplicate(
      { name: 'Berlin Bouldering', coordinates: berlin },
      { name: 'Berlin Bouldering', coordinates: nearBerlin },
      THRESHOLDS,
    );

    expect(strongestGroupDuplicate([{ score: weak }, { score: strong }])?.score).toBe(strong);
    expect(strongestGroupDuplicate([{ score: weak }])).toBeUndefined();
  });

  it('has no auto-reject verdict at all', () => {
    // The one deliberate difference from `scoreBusinessDuplicate`: §10 lists
    // duplicate detection beside "reviewer notes", so it annotates and never
    // refuses.
    expect(
      GroupDuplicateThresholdsSchema.safeParse({ ...THRESHOLDS, autoRejectScore: 0.95 }).success,
    ).toBe(false);
  });
});

describe('the assignable organizer roles (GRP-3)', () => {
  it('excludes the primary organizer, which is what a transfer moves', () => {
    expect(ASSIGNABLE_GROUP_ROLES).not.toContain(PRIMARY_ORGANIZER_ROLE);
    expect(isAssignableGroupRole(PRIMARY_ORGANIZER_ROLE)).toBe(false);
    expect(isAssignableGroupRole('group.co_organizer')).toBe(true);
    expect(isAssignableGroupRole('business.owner')).toBe(false);
  });
});

describe('the vocabularies are closed', () => {
  it('names five hideable sections, exactly feature map §10’s list', () => {
    expect([...GROUP_HIDDEN_SECTIONS]).toEqual([
      'member_list',
      'descriptions',
      'locations',
      'discussions',
      'albums',
    ]);
  });

  it('tells a member who left from one who was removed and one who was banned', () => {
    // §10 asks for "remove/ban/reinstate" as three verbs, so `banned` cannot be
    // a flag on `removed`.
    expect([...GROUP_MEMBER_STATUSES]).toEqual(['pending', 'active', 'left', 'removed', 'banned']);
  });

  it('gives every status a transition list', () => {
    for (const status of GROUP_STATUSES) {
      expect(GROUP_STATUS_TRANSITIONS[status]).toBeDefined();
    }
  });
});
