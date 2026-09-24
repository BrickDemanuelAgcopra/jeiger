/**
 * What the recommend-a-profile surfaces know without asking anybody
 * (`PROF-6`; P87e).
 *
 * `lib/` rather than `lib/server/`: the panel and the list are Client
 * Components, and `server-boundary.test.ts` fails a client file that can reach
 * a `server-only` module transitively. It is also where the two paths live,
 * because a `'use server'` module may only export async functions.
 *
 * Every **rule** is in `@jeiger/contracts` — the token's shape, the expiry
 * arithmetic, the two refusal catalogues — because `apps/mobile` applies the
 * same ones and a second copy could decide differently (the P56 bar).
 */

import {
  RECOMMENDATION_LINK_REFUSALS,
  RECOMMENDATION_MINT_REFUSALS,
  RECOMMENDATION_PATH,
  type ProfileRecommendation,
} from '@jeiger/contracts';

/** Where the links this account has sent are listed. */
export const SENT_RECOMMENDATIONS_PATH = '/settings/recommendations';

/**
 * Where a recommendation link lands.
 *
 * **The contracts' own constant**, not a copy of it: `buildRecommendationLinks`
 * builds every mailed URL from `RECOMMENDATION_PATH`, and a second spelling
 * here would be a link that silently pointed nowhere — the failure q541 put
 * sixty-eight seeded notification rows into. `test/unit/boost-recommend-view`
 * additionally checks that a route file exists at it.
 */
export const RECOMMENDATION_LANDING_PATH: string = RECOMMENDATION_PATH;

/**
 * The refusals a minting control has a sentence for.
 *
 * `sharing_off` is the **subject's** own switch and is answered plainly rather
 * than folded into a 404: the sharer can already see the profile, so hiding
 * the reason would teach them nothing and make the screen say "something went
 * wrong" about a deliberate choice somebody made.
 */
export const RECOMMEND_REFUSALS: readonly string[] = [
  ...RECOMMENDATION_MINT_REFUSALS,
  'flag',
  'geo',
  'mode',
  'plan',
  'role',
  'quota',
];

/** The refusals the landing page and the accept have a sentence for. */
export const RECOMMENDATION_LINK_CODES: readonly string[] = [...RECOMMENDATION_LINK_REFUSALS];

/**
 * What became of one link, as a single word a row shows.
 *
 * Order matters and is the row's own order of finality: a link that was
 * accepted stays "accepted" even after its expiry passes, because the thing
 * that happened to it is that somebody answered it. Expiry is computed from
 * `expiresAt` rather than stored, so a row cannot disagree with the clock.
 */
export type RecommendationState = 'accepted' | 'revoked' | 'expired' | 'opened' | 'sent';

export function recommendationStateOf(link: ProfileRecommendation, now: Date): RecommendationState {
  if (link.acceptedAt !== null) return 'accepted';
  if (link.revokedAt !== null) return 'revoked';
  if (Date.parse(link.expiresAt) <= now.getTime()) return 'expired';
  return link.openedAt === null ? 'sent' : 'opened';
}

/**
 * Whether a link can still be turned off.
 *
 * Only one that has not been answered and has not already been withdrawn.
 * An **expired** link is still revocable, because the API accepts it and
 * because "withdraw" is about the sender's intent rather than about whether
 * the link would still work.
 */
export function recommendationRevocable(link: ProfileRecommendation): boolean {
  return link.acceptedAt === null && link.revokedAt === null;
}
