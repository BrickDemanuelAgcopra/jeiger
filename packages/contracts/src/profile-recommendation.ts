/**
 * Recommend a profile to a friend — `PROF-6` (P87d · TASK-087d; feature map §2
 * row 22; ADR-109).
 *
 * > `| Recommend profile to a friend (app-only deep link) | Share | — |
 * > Sharing flag, deep-link security, referral analytics | B |`
 *
 * That row and `PROF-6`'s one line ("Recommend profile to a friend via secure
 * deep link") are the whole specification, so most of what follows is a record
 * of what was **not** invented.
 *
 * ## The link is a bearer credential, and it is single-use
 *
 * ADR-054's recipe, restated by every sibling since (`invitation_tokens`,
 * `date_shares`, `gift_codes`, `event_dating_codes`): 256 bits from the
 * CSPRNG as base64url, only the SHA-256 stored, looked up by hash, and the
 * plaintext handed back exactly once — in the answer that mints it.
 *
 * Where it differs from P69's Share Date, which is the closest sibling: a date
 * share is a **live view** that is never spent, and this one is a single-use
 * introduction. So the two acts are split, the way an invitation's are (P46):
 *
 * - **Reading never spends.** A link fetched twice, previewed by a messaging
 *   app or opened and then backgrounded must still work. The read answers two
 *   names and nothing else (see {@link ProfileRecommendationViewSchema}).
 * - **The answer spends it.** Accepting is what discloses *which account* the
 *   recommendation is for, what records the referral, and what burns the link.
 *
 * ## Why the read answers so little
 *
 * A profile is signed-in only, deliberately (PRD §12 q51) — it carries dating
 * answers. A landing page that showed a photograph and a bio to whoever holds
 * the link would undo that decision by the back door, so the read answers who
 * recommended and who is recommended, by display name, and the **account id
 * arrives only with the accept**. That is also what makes the link honestly
 * "app-only" (§2): the web page has nothing to show but an invitation to open
 * the app.
 *
 * ## The steps are the referral analytics
 *
 * §2's Super Admin column asks for three things and this is the third.
 * {@link REFERRAL_STEPS} is the closed catalogue behind both the counter and
 * the `analytics_events` rows; the figures a console reports are recomputed
 * from `profile_recommendations`, never incremented.
 */

import { z } from 'zod';

import { InvitationTokenSchema } from './invitation.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* --------------------------------------------------------------- the token */

/**
 * The shape a minted recommendation token has — anything else is refused
 * before a lookup, so a guessed or truncated link costs a regular expression
 * rather than a query.
 */
export function looksLikeRecommendationToken(value: unknown): value is string {
  return InvitationTokenSchema.safeParse(value).success;
}

/** Where a recommendation link lands: `/r?t=…` on the web, `jeiger://r?t=…`. */
export const RECOMMENDATION_PATH = '/r';

/** Both surfaces of one link (PDD §12's last line). */
export interface RecommendationLinks {
  /** `https://jeiger.app/r?t=…` — the one to share; it universal-links into the app. */
  readonly url: string;
  /** `jeiger://r?t=…` — the same destination, for a client that already has the app. */
  readonly appUrl: string;
}

/**
 * Build both surfaces from a minted token.
 *
 * Not `buildDeepLinks`, and the difference is the query string: that helper
 * validates a *path* against `DeepLinkTemplateSchema`, which has no notion of
 * a secret travelling as a parameter and would refuse this one. So the origin
 * is checked here instead, the token is checked against the shape we mint, and
 * `t` is the parameter name every other bearer link on this platform uses —
 * which is what keeps it in `SENSITIVE_KEYS` (P46) and therefore out of pino
 * and out of the OpenTelemetry span.
 */
export function buildRecommendationLinks(
  token: string,
  scheme: string,
  webBaseUrl: string,
): RecommendationLinks {
  if (!looksLikeRecommendationToken(token)) {
    throw new TypeError('A recommendation link is built from a minted token only.');
  }
  const url = new URL(RECOMMENDATION_PATH, webBaseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('notification.web_base_url must be an http(s) origin.');
  }
  url.search = `t=${token}`;
  if (!/^[a-z][a-z0-9+.-]*$/iu.test(scheme)) {
    throw new TypeError('notification.deep_link_scheme must be a URI scheme.');
  }
  return {
    url: url.toString(),
    // `jeiger://r?t=…`, not `jeiger:///r?t=…`: the path's leading slash becomes
    // the `//` separator's own, which is what the mobile router expects.
    appUrl: `${scheme}://${RECOMMENDATION_PATH.replace(/^\//u, '')}?t=${token}`,
  };
}

/* --------------------------------------------------------------- the rules */

/**
 * How long a link lives and how many an account may have outstanding.
 *
 * A **working default**, the way `dating.instant_match_rules` has one and the
 * opposite way round from `moderation.thresholds`: both numbers are
 * *restrictions*, so no row would mean a link that never expires and an
 * unbounded number of them — wider than anything an administrator would have
 * chosen. What keeps the feature closed on a fresh install is the
 * `profile_recommendations` flag, which ships off like every other new
 * capability.
 *
 * `global` rather than `region`: a link's lifetime is not a fact about a
 * market. What a market decides is whether the feature runs there at all, and
 * that is the flag's country targeting.
 *
 * Neither number is documented anywhere (PRD §12 q673). Seven days is the
 * span over which somebody actually opens a link a friend sent them, and
 * twenty-five outstanding links is far more than the feature's own shape
 * suggests anybody needs — it exists so that a compromised session cannot mint
 * without bound, not to ration a person.
 */
export const ProfileRecommendationRulesSchema = z
  .object({
    expiryHours: z.int().positive().max(8_760),
    maxLive: z.int().positive().max(1_000),
  })
  .strict();
export type ProfileRecommendationRules = z.infer<typeof ProfileRecommendationRulesSchema>;

export const DEFAULT_PROFILE_RECOMMENDATION_RULES: ProfileRecommendationRules = {
  expiryHours: 168,
  maxLive: 25,
};

/** When a link minted at `createdAt` stops working. */
export function recommendationExpiresAt(createdAt: Date, rules: ProfileRecommendationRules): Date {
  return new Date(createdAt.getTime() + rules.expiryHours * 3_600_000);
}

/* ------------------------------------------------------------- the refusals */

/**
 * Why a link did not work. Three ends, and a surface draws each as a sentence
 * rather than as a not-found page (P53's rule).
 *
 * A **forged** token, a real token that names nothing, and one whose subject
 * is no longer somebody this viewer may see are deliberately the same
 * `not_found`: telling them apart would confirm that a link — and therefore an
 * account — exists.
 */
export const RECOMMENDATION_LINK_REFUSALS = [
  'recommendation_not_found',
  'recommendation_revoked',
  'recommendation_expired',
  'recommendation_used',
  'recommendation_own_link',
] as const;
export type RecommendationLinkRefusal = (typeof RECOMMENDATION_LINK_REFUSALS)[number];

export const RECOMMENDATION_LINK_MESSAGES: Readonly<Record<RecommendationLinkRefusal, string>> =
  Object.freeze({
    recommendation_not_found: 'This link does not work.',
    recommendation_revoked: 'The person who sent this link turned it off.',
    recommendation_expired: 'This link has expired.',
    recommendation_used: 'Somebody has already opened this link.',
    recommendation_own_link: 'This link is not for you — it is one you are part of.',
  });

/**
 * Why a link could not be minted.
 *
 * `sharing_off` is the subject's own `allowProfileSharing`, and it is the one
 * refusal here that is about somebody other than the person asking. It is
 * answered plainly rather than folded into a 404 because the sharer can
 * already see the profile — hiding the reason would teach them nothing and
 * would make a screen say "something went wrong" about a deliberate choice.
 */
export const RECOMMENDATION_MINT_REFUSALS = ['sharing_off', 'too_many_live'] as const;
export type RecommendationMintRefusal = (typeof RECOMMENDATION_MINT_REFUSALS)[number];

export const RECOMMENDATION_MINT_MESSAGES: Readonly<Record<RecommendationMintRefusal, string>> =
  Object.freeze({
    sharing_off: 'This profile cannot be recommended.',
    too_many_live: 'You have too many recommendation links open. Let some expire first.',
  });

/* ------------------------------------------------------------ the analytics */

/**
 * §2's "referral analytics", as the closed set of things that can happen to a
 * recommendation.
 *
 * One step per act, and every one of them is an act somebody took:
 * `recommended` when a link is minted, `opened` the **first** time it is read
 * (a second read of the same link is the same person looking again, and
 * counting it would make the open rate a measure of how often people refresh),
 * `accepted` when it is spent, and `revoked` when its sender turns it off.
 * There is no `expired` step — nothing happens at an expiry, and a figure for
 * it is the arithmetic a console does over the rows.
 */
export const REFERRAL_STEPS = ['recommended', 'opened', 'accepted', 'revoked'] as const;
export type ReferralStep = (typeof REFERRAL_STEPS)[number];

export const REFERRAL_ANALYTICS_PREFIX = 'referral.';

/* ------------------------------------------------------------------ the wire */

/** One link, as its sender sees it. The token is never in here. */
export const ProfileRecommendationSchema = z
  .object({
    id: IdSchema,
    subjectUserId: IdSchema,
    subjectDisplayName: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    openedAt: IsoDateTimeSchema.nullable(),
    acceptedAt: IsoDateTimeSchema.nullable(),
    revokedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ProfileRecommendation = z.infer<typeof ProfileRecommendationSchema>;

/**
 * What became of one link, as the single word a row shows.
 *
 * Order matters and is the row's own order of finality: a link that was
 * accepted stays "accepted" after its expiry passes, because the thing that
 * happened to it is that somebody answered it. Expiry is computed from
 * `expiresAt` rather than stored, so a row cannot disagree with the clock.
 *
 * In contracts rather than in `apps/web` (where P87e wrote it) because
 * `apps/mobile` lists the same rows and a second copy could **decide
 * differently** — the P56 bar. "Is this link still live?" has one answer.
 */
export type RecommendationState = 'accepted' | 'revoked' | 'expired' | 'opened' | 'sent';

export function recommendationStateOf(
  link: Pick<ProfileRecommendation, 'acceptedAt' | 'revokedAt' | 'expiresAt' | 'openedAt'>,
  now: Date,
): RecommendationState {
  if (link.acceptedAt !== null) return 'accepted';
  if (link.revokedAt !== null) return 'revoked';
  if (Date.parse(link.expiresAt) <= now.getTime()) return 'expired';
  return link.openedAt === null ? 'sent' : 'opened';
}

/**
 * Whether a link can still be turned off.
 *
 * Only one that has not been answered and has not already been withdrawn. An
 * **expired** link is still revocable, because the API accepts it and because
 * "withdraw" is about the sender's intent rather than about whether the link
 * would still work.
 */
export function recommendationRevocable(
  link: Pick<ProfileRecommendation, 'acceptedAt' | 'revokedAt'>,
): boolean {
  return link.acceptedAt === null && link.revokedAt === null;
}

/**
 * What minting answers — the **one** place the link appears.
 *
 * Both surfaces, because the sharer's app decides which to hand the OS share
 * sheet, and neither is stored: the row holds a hash.
 */
export const ProfileRecommendationCreatedSchema = z
  .object({
    recommendation: ProfileRecommendationSchema,
    url: z.string().url(),
    appUrl: z.string(),
  })
  .strict();
export type ProfileRecommendationCreated = z.infer<typeof ProfileRecommendationCreatedSchema>;

/**
 * What reading a link answers: two display names, and whether it is still
 * open.
 *
 * No account id, no photograph, no bio, no counts. Everything that identifies
 * the subject beyond a display name waits for the accept — see the header.
 */
export const ProfileRecommendationViewSchema = z
  .object({
    recommendedBy: z.string().nullable(),
    subjectDisplayName: z.string().nullable(),
    expiresAt: IsoDateTimeSchema,
    /** True once this viewer has accepted it; the accept is then a repeat. */
    acceptedByYou: z.boolean(),
  })
  .strict();
export type ProfileRecommendationView = z.infer<typeof ProfileRecommendationViewSchema>;

/** What accepting answers: who the profile belongs to, at last. */
export const ProfileRecommendationAcceptedSchema = z
  .object({
    userId: IdSchema,
    /** False when this account had already accepted this link — a retry, not an error. */
    accepted: z.boolean(),
  })
  .strict();
export type ProfileRecommendationAccepted = z.infer<typeof ProfileRecommendationAcceptedSchema>;

/* ----------------------------------------------------------------- the admin */

/**
 * §2's Super Admin column, answered as one explained view.
 *
 * Figures are **recomputed from the rows**, never incremented: a counter that
 * drifts from the table it claims to describe is worse than no counter, and
 * the same arithmetic run twice must give the same answer (P64's rule for
 * `statsFromOutcomes`).
 */
export const ReferralInsightsSchema = z
  .object({
    windowDays: z.int().positive(),
    recommended: z.int().nonnegative(),
    opened: z.int().nonnegative(),
    accepted: z.int().nonnegative(),
    revoked: z.int().nonnegative(),
    /** `accepted / recommended`, or `null` when nothing was recommended. */
    acceptanceRate: z.number().min(0).max(1).nullable(),
  })
  .strict();
export type ReferralInsights = z.infer<typeof ReferralInsightsSchema>;

export const AdminRecommendationRulesSchema = z
  .object({
    enabled: z.boolean(),
    rules: ProfileRecommendationRulesSchema,
    insights: ReferralInsightsSchema,
  })
  .strict();
export type AdminRecommendationRules = z.infer<typeof AdminRecommendationRulesSchema>;

/** The tallies a console reports, from the rows themselves. */
export interface ReferralTallies {
  readonly recommended: number;
  readonly opened: number;
  readonly accepted: number;
  readonly revoked: number;
}

/**
 * The acceptance rate, or `null` when nothing was recommended.
 *
 * `null` rather than zero, for the reason P85e states about an unmeasured
 * rate: nought per cent and "nobody has tried yet" are different facts, and a
 * console showing the first for the second is the most misleading number such
 * a screen can print.
 */
export function referralInsights(tallies: ReferralTallies, windowDays: number): ReferralInsights {
  return {
    windowDays,
    recommended: tallies.recommended,
    opened: tallies.opened,
    accepted: tallies.accepted,
    revoked: tallies.revoked,
    acceptanceRate:
      tallies.recommended === 0 ? null : Math.min(1, tallies.accepted / tallies.recommended),
  };
}
