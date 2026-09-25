/**
 * What Content ▸ Talk explains, and its closed vocabularies (`SOC-4`, feature
 * map §19 "Forum admin, taxonomy, moderation", §40; P88f over P88b's
 * `/admin/forum`).
 *
 * `lib/qa-console.ts`'s shape: `satisfies` makes a misspelt key a compile
 * error, and `talk-console.test.ts` sweeps the lists against the shipped
 * catalogues so a key that is renamed or dropped fails there rather than
 * rendering an empty panel. No `server-only`: the page, the actions and the
 * test all read it.
 *
 * ## The three columns, and which of them this console edits
 *
 * - **Moderation** — the one decision here: remove a thread or a reply (with a
 *   reason the author's appeal reads), lock a thread or reopen it.
 * - **Taxonomy** — *read*. The forum has no vocabulary of its own (PRD §12
 *   q696): threads are filed under the platform's categories and cities, which
 *   are edited at Businesses ▸ Categories and Locations ▸ Cities.
 * - **Forum admin** — *explained*. `forum.limits`, `forum.default_sort` and the
 *   `talk_forum` switch each have an audited editor already, which is what
 *   `GET /admin/forum/settings` says by answering `editors` and offering no
 *   write.
 *
 * `grants` is empty for Q&A's reason: §29's matrix sells no forum tier, and a
 * feature key invented for it would refuse every account at `can()`'s `plan`
 * step (the q543 trap).
 */

import type { ConsoleRules } from '@/lib/qa-console';

export const TALK_PATH = '/content/talk';

export function talkThreadPath(threadId: string): string {
  return `${TALK_PATH}/${threadId}`;
}

/** The permission every `/admin/forum` route asks, reads and decisions alike. */
export const TALK_MODERATE = 'permission.content.moderate' as const;

export const TALK_CONSOLE = {
  keys: ['forum.limits', 'forum.default_sort'],
  flags: ['talk_forum'],
  grants: [],
} as const satisfies ConsoleRules;

/**
 * Where each rule `GET /admin/forum/settings` names is edited **in this
 * console** — the API answers its own routes (`/admin/config`,
 * `/admin/flags`…), which are not pages here.
 */
export const TALK_RULE_EDITORS = {
  config: '/system/global-settings',
  flags: '/system/feature-flags',
  categories: '/businesses/categories-services-amenities-attributes',
  cities: '/locations/cities',
} as const;

/** The API's `editors` keys, mapped to {@link TALK_RULE_EDITORS}. */
export const TALK_EDITOR_OF: Readonly<Record<string, keyof typeof TALK_RULE_EDITORS>> = {
  'forum.*': 'config',
  talk_forum: 'flags',
  categories: 'categories',
  cities: 'cities',
};

/**
 * What a decision did, for the URL it comes back on. A removed thread leaves
 * the published list its form was drawn in, so the outcome is said by the
 * page — read back against this closed list, never echoed raw (P52).
 */
export const TALK_OUTCOMES = [
  'removed',
  'already-removed',
  'locked',
  'unlocked',
  'unchanged',
] as const;
export type TalkOutcome = (typeof TALK_OUTCOMES)[number];

export function toTalkOutcome(value: unknown): TalkOutcome | undefined {
  return TALK_OUTCOMES.find((outcome) => outcome === value);
}

export const TALK_OUTCOME_COPY: Readonly<Record<TalkOutcome, string>> = {
  removed:
    'Removed. The post and its reason stay, so an appeal has something to point at; readers see a tombstone.',
  'already-removed': 'Already removed — no second audit row was written.',
  locked: 'Locked. It stays readable and reportable; nobody can reply, its author included.',
  unlocked: 'Reopened for replies.',
  unchanged: 'It was already in that state — nothing was written.',
};

/**
 * `returnTo`, as the browser sent it: a same-origin path under the console, or
 * the console itself. Anything else would make a moderation form an open
 * redirect.
 */
export function talkReturnPath(raw: unknown): string {
  if (typeof raw !== 'string') return TALK_PATH;
  if (raw !== TALK_PATH && !raw.startsWith(`${TALK_PATH}?`) && !raw.startsWith(`${TALK_PATH}/`)) {
    return TALK_PATH;
  }
  // `//` and `\` would leave the origin; a path under the console never needs either.
  return raw.includes('//') || raw.includes('\\') ? TALK_PATH : raw;
}

/** `path` with `?done=<outcome>` set, keeping the filters it already had. */
export function withTalkOutcome(path: string, outcome: TalkOutcome): string {
  const [base, search = ''] = path.split('?');
  const params = new URLSearchParams(search);
  params.set('done', outcome);
  return `${base ?? TALK_PATH}?${params.toString()}`;
}
