/**
 * What a group page draws, decided once (`GRP-1`, `GRP-2`, feature map §10).
 *
 * ## The decisions moved to `@jeiger/contracts` in P56; the web parts stayed
 *
 * `apps/mobile`'s group screen asks the same two questions — which join control
 * to draw, and whether a section is withheld rather than empty — and the answers
 * are presentation rules with no HTML in them. `group-membership.ts` in the
 * contracts package holds them now; this module re-exports it, so the pages and
 * `test/unit/group-view.test.ts` are unchanged.
 *
 * What is still web's own is below: the tab route helper, and the reader that
 * turns a `FormData` into join answers — `FormDataEntryValue` is a DOM type and
 * a React Native form has no `FormData` to read.
 */

export {
  GROUP_TABS,
  isHidden,
  joinLabelKey,
  joinStateOf,
  mayTakePart,
  roleMessageKey,
  type GroupTab,
  type JoinState,
} from '@jeiger/contracts';

import type { GroupTab } from '@jeiger/contracts';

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
