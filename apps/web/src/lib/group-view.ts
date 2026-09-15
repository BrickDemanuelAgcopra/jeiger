/**
 * What a group page draws, decided once (`GRP-1`, `GRP-2`, feature map §10).
 *
 * Pure and importable from a Client Component. Two decisions live here rather
 * than in the pages, because each is asked by more than one of them:
 *
 * ## Which join control, if any
 *
 * `GET /groups/:groupId/members/me` answers a relation *and* the membership
 * row, and the button needs both: `relation` folds "asked and waiting", "left"
 * and "never asked" into `outsider`, which is right for deciding what to hide
 * and wrong for drawing the button. A pending person shown "Ask to join" would
 * send a second request the API only refuses; a banned person shown it would be
 * told no in a way that looks like a bug.
 *
 * ## A hidden section says so
 *
 * `hiddenForViewer` is the API's own answer from `groupVisibilityFor`, and a
 * page renders "the organizers keep this to members" instead of an empty list.
 * An empty member list reads as "nobody has joined", which for a private
 * community is a lie rather than a withholding — the same reason the API
 * answers `memberCount: null` and not zero.
 *
 * Presentation only. The API refuses the read on its own.
 */

import type {
  Group,
  GroupHiddenSection,
  GroupMembershipPolicy,
  GroupViewer,
} from '@jeiger/contracts';

export type JoinState =
  /** Nobody is signed in: the control is a link to sign in, back to this page. */
  | 'sign_in'
  /** Runs the group. Nothing to join; a link to the organizer console instead. */
  | 'organizer'
  /** Belongs. The control is "Leave". */
  | 'member'
  /** Asked, and an organizer has not answered yet. */
  | 'pending'
  /** Banned. No control at all — the API refuses a join, and saying so is enough. */
  | 'banned'
  /** Never asked, left, or was removed — all of which may ask (again). */
  | 'can_join'
  /** The group is not approved, so nobody may join it. */
  | 'closed';

export function joinStateOf(
  group: Pick<Group, 'status'>,
  viewer: GroupViewer | null,
  signedIn: boolean,
): JoinState {
  if (!signedIn) return group.status === 'approved' ? 'sign_in' : 'closed';
  if (viewer?.relation === 'organizer') return 'organizer';
  if (group.status !== 'approved') return 'closed';

  switch (viewer?.membership?.status) {
    case 'active':
      return 'member';
    case 'pending':
      return 'pending';
    case 'banned':
      return 'banned';
    default:
      return 'can_join';
  }
}

/** The submit label's message key. The group decides the policy; the copy follows it. */
export function joinLabelKey(policy: GroupMembershipPolicy): 'join' | 'askToJoin' {
  return policy === 'open' ? 'join' : 'askToJoin';
}

export function isHidden(
  group: Pick<Group, 'hiddenForViewer'>,
  section: GroupHiddenSection,
): boolean {
  return group.hiddenForViewer.includes(section);
}

/** Whether this viewer may take part in discussions (post, reply, like). */
export function mayTakePart(state: JoinState): boolean {
  return state === 'member' || state === 'organizer';
}

export const GROUP_TABS = ['about', 'events', 'members', 'discussions'] as const;
export type GroupTab = (typeof GROUP_TABS)[number];

/** `/groups/:slug`, `/groups/:slug/events`, … */
export function groupTabHref(slug: string, tab: GroupTab): string {
  const base = `/groups/${encodeURIComponent(slug)}`;
  return tab === 'about' ? base : `${base}/${tab}`;
}

/**
 * The join answers a form submitted, keyed by question id.
 *
 * Fields are named `answer:<questionId>`; anything else in the form is not an
 * answer. Blank answers are left out rather than sent as `""`, so a required
 * question left empty reaches the API as missing and comes back as the API's
 * own field error.
 */
export const ANSWER_FIELD_PREFIX = 'answer:';

export function answersFromEntries(
  entries: Iterable<readonly [string, FormDataEntryValue]>,
): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!name.startsWith(ANSWER_FIELD_PREFIX) || typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed.length === 0) continue;
    answers[name.slice(ANSWER_FIELD_PREFIX.length)] = trimmed;
  }
  return answers;
}

/**
 * A role key as a message key under `groups.roles`.
 *
 * `group.co_organizer` → `co_organizer`. An unknown key comes back `null`, and
 * the page shows nothing rather than the literal key.
 */
const KNOWN_ROLES = new Set([
  'primary_organizer',
  'co_organizer',
  'assistant_organizer',
  'event_organizer',
  'event_host',
]);

export function roleMessageKey(role: string): string | null {
  const bare = role.startsWith('group.') ? role.slice('group.'.length) : role;
  return KNOWN_ROLES.has(bare) ? bare : null;
}
