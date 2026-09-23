/**
 * Profile badges (`PROF-5`, PDD §5.2 — `user_badges`).
 *
 * `PROF-5`: "badges (Elite, Meetup+, verified)". Feature map §2's Super Admin
 * column is "Badge manager"; §16 names the recognitions ("Elite (Gold/Black) …
 * Super Organizer; Meetup+ badge") and gives the console "approve/revoke"; §30
 * names the two verification badges. §40 files all of it under
 * **Users ▸ Elite/Recognitions**.
 *
 * This file is the catalogue, on the same terms as `config-keys.ts`,
 * `flag-keys.ts` and `notification-templates.ts`: a badge key exists here or it
 * does not exist. Three rules.
 *
 * 1. **Every key is named by a document.** Nine of them, each carrying its
 *    source. Feature map §16's "RPS badges" are the three `rps_*` keys P64
 *    added under `RPS-7` (PRD §12 q360 records the vocabulary as a working
 *    default); §13's virtual-goods economy of cosmetic badges bought with coins
 *    is a different thing on a different table and is still not here.
 *
 * 2. **Two engines award.** §16's Super Admin column asks for a "Rule engine,
 *    thresholds, approve/revoke"; P18 built the console half, P50 the Super
 *    Organizer rule and P64 the RPS rules (`rps.badge_thresholds`), all through
 *    the `EARNED_BADGES` port, which never overrides an administrator's
 *    decision. `awardedBy` records where each badge is *expected* to come
 *    from, so the prompt that builds the recognitions engine (Elite) or reads
 *    a subscription (Meetup+) knows which rows it owns.
 *
 * 3. **A badge is not an entitlement.** `FEATURE_KEYS` has a `badges` key and
 *    it means something else — whether a *plan* grants its holder badges at
 *    all. What a badge grants is nothing: it is displayed. Conflating the two
 *    would make revoking a badge a billing operation.
 */

import { z } from 'zod';
import { AdminReasonSchema } from './admin-users.js';
import { IsoDateTimeSchema, IdSchema } from './primitives.js';

/**
 * Where a badge is expected to come from.
 *
 * `admin` is the only source P18 implements. The other two are recorded so a
 * later prompt can claim its rows rather than inventing a second table: an
 * `earned` badge is P22's recognition rule engine, a `plan` badge is P26's
 * subscription lifecycle, and a `verification` badge is P70's review queue.
 */
export const BADGE_SOURCES = ['admin', 'earned', 'plan', 'verification'] as const;
export const BadgeSourceSchema = z.enum(BADGE_SOURCES);
export type BadgeSource = z.infer<typeof BadgeSourceSchema>;

export interface BadgeDefinition {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  /** Where the badge is expected to come from once every prompt has landed. */
  readonly awardedBy: BadgeSource;
  /** Which document names it — checked by review, not decoration. */
  readonly source: string;
}

function badge<const TKey extends string>(
  definition: BadgeDefinition & { readonly key: TKey },
): BadgeDefinition & { readonly key: TKey } {
  return definition;
}

export const BADGES = [
  badge({
    key: 'elite_gold',
    label: 'Elite',
    description: 'The reviewer recognition programme’s standard tier.',
    awardedBy: 'earned',
    source: 'Feature map §16 ("Elite (Gold/Black)"), §40 ("Users ▸ Elite/Recognitions"); PROF-5',
  }),
  badge({
    key: 'elite_black',
    label: 'Elite Black',
    description: 'The reviewer recognition programme’s highest tier.',
    awardedBy: 'earned',
    source: 'Feature map §16 ("Elite (Gold/Black)")',
  }),
  /*
   * `REV-3` (P85c). The third `earned` recognition, and the only one of §16's
   * list whose rule is a *fact* rather than a threshold: you either wrote the
   * first review of something or you did not. `review.elite_criteria` decides
   * the two tiers above; nothing decides this one, which is why it has no
   * numbers anywhere.
   *
   * §16 also names "check-in badges" and "achievements". Neither is here:
   * there is no consumer check-in in the platform (PRD §12 q621) and
   * "achievements" names no achievement, and this catalogue's own rule is that
   * a vocabulary is easier to grow than to shrink once granted.
   */
  badge({
    key: 'first_to_review',
    label: 'First to review',
    description: 'Wrote the first review of a business, product, event or group.',
    awardedBy: 'earned',
    source: 'Feature map §16 ("first-to-review"), §40 ("Users ▸ Elite/Recognitions"); REV-3',
  }),
  badge({
    key: 'meetup_plus',
    label: 'Meetup+',
    description: 'Held while the account carries an active Meetup+ subscription.',
    awardedBy: 'plan',
    source: 'Feature map §2, §16 ("Meetup+ badge"); PROF-5',
  }),
  badge({
    key: 'super_organizer',
    label: 'Super Organizer',
    description: 'Organizer quality recognition on groups and events.',
    awardedBy: 'earned',
    source: 'Feature map §10, §16 ("Super Organizer badge")',
  }),
  badge({
    key: 'photo_verified',
    label: 'Photo verified',
    description: 'A selfie has been matched against the profile’s photos.',
    awardedBy: 'verification',
    source: 'Feature map §30 ("Photo/selfie verification (mandatory by region), badge"); VER-1',
  }),
  badge({
    key: 'id_verified',
    label: 'ID verified',
    description: 'A government identity document has been checked by the provider.',
    awardedBy: 'verification',
    source: 'Feature map §30 ("Government ID … ID badge"); VER-1',
  }),
  /*
   * `RPS-7` (P64). Three keys, each answering one figure of `rps_player_stats`
   * through `rpsBadgesEarned` in `rps-standings.ts`; the thresholds are the
   * `rps.badge_thresholds` row. Fewer keys than the feature could carry, on
   * purpose: a vocabulary is easier to grow than to shrink once granted.
   */
  badge({
    key: 'rps_first_win',
    label: 'First win',
    description: 'Won a Rock-Paper-Scissors challenge.',
    awardedBy: 'earned',
    source: 'Feature map §16 ("RPS badges"), §13 ("badges"); RPS-7; PRD §12 q360',
  }),
  badge({
    key: 'rps_hot_streak',
    label: 'Hot streak',
    description: 'Won several Rock-Paper-Scissors challenges in a row.',
    awardedBy: 'earned',
    source: 'Feature map §16 ("RPS badges"); RPS-7; PRD §12 q360',
  }),
  badge({
    key: 'rps_veteran',
    label: 'RPS veteran',
    description: 'Played many Rock-Paper-Scissors challenges to a result.',
    awardedBy: 'earned',
    source: 'Feature map §16 ("RPS badges"); RPS-7; PRD §12 q360',
  }),
] as const satisfies readonly BadgeDefinition[];

export type BadgeKey = (typeof BADGES)[number]['key'];

export const BADGE_KEYS: readonly BadgeKey[] = BADGES.map((entry) => entry.key);

export const BadgeKeySchema = z.enum(BADGE_KEYS as unknown as readonly [BadgeKey, ...BadgeKey[]]);

const byKey = new Map<string, BadgeDefinition>(BADGES.map((entry) => [entry.key, entry]));

/** Look one up. `undefined` for an uncatalogued key — callers refuse those. */
export function badgeDefinition(key: string): BadgeDefinition | undefined {
  return byKey.get(key);
}

/**
 * A revoked badge keeps its row.
 *
 * Deleting it would lose *that it was ever held*, which is the question support
 * asks after an appeal — and §16's console offers "revocation" beside
 * "approve", not deletion.
 */
export const BADGE_STATUSES = ['active', 'revoked'] as const;
export const BadgeStatusSchema = z.enum(BADGE_STATUSES);
export type BadgeStatus = z.infer<typeof BadgeStatusSchema>;

/** One `user_badges` row, as the profile and the console read it. */
export const UserBadgeSchema = z
  .object({
    badgeKey: BadgeKeySchema,
    label: z.string(),
    status: BadgeStatusSchema,
    grantedAt: IsoDateTimeSchema,
    revokedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type UserBadge = z.infer<typeof UserBadgeSchema>;

/** The console's fuller row: who decided, and why. Never on a public profile. */
export const AdminUserBadgeSchema = UserBadgeSchema.extend({
  grantedBy: IdSchema.nullable(),
  revokedBy: IdSchema.nullable(),
  reason: z.string(),
}).strict();
export type AdminUserBadge = z.infer<typeof AdminUserBadgeSchema>;

/*
 * A grant and a revocation both need a reason, and it is `AdminReasonSchema` —
 * the one `admin-users.ts` already puts on a suspension, a ban and an
 * impersonation — rather than a second floor that would drift from it. "Granted"
 * with no explanation is the audit row that answers nothing six months later.
 */

export const BadgeGrantSchema = z
  .object({ badgeKey: BadgeKeySchema, reason: AdminReasonSchema })
  .strict();
export type BadgeGrant = z.infer<typeof BadgeGrantSchema>;

export const BadgeRevokeSchema = z.object({ reason: AdminReasonSchema }).strict();
export type BadgeRevoke = z.infer<typeof BadgeRevokeSchema>;

/*
 * The console's two reads (P85e · TASK-085e, feature map §40 Users ▸
 * Elite/Recognitions).
 *
 * `admin-badges.controller.ts` has said since P18 that there is "no 'everyone
 * who holds Elite' route here — that is a list §40 files under Users, and P31
 * builds the console that needs it". P31 filed the cohort as a `plannedIn`
 * sentence instead, because no endpoint answered the query. These are that
 * endpoint's shapes.
 *
 * **A tally is the landing and a page of holders is the drill-down**, rather
 * than one list of every badge ever granted: §16 names ten recognitions and
 * the question an operator arrives with is "how many people hold Elite", not
 * "what happened to `user_badges` this week". The tally counts `active` and
 * `revoked` separately because a revocation keeps its row — a single count
 * would quietly include people the platform took the badge away from.
 */

/** How many accounts hold one catalogued badge, and how many once did. */
export const BadgeTallySchema = z
  .object({
    badgeKey: BadgeKeySchema,
    label: z.string(),
    /** Where the badge is *expected* to come from — `BADGES`' own field. */
    awardedBy: BadgeSourceSchema,
    active: z.int().nonnegative(),
    revoked: z.int().nonnegative(),
  })
  .strict();
export type BadgeTally = z.infer<typeof BadgeTallySchema>;

/**
 * One holder.
 *
 * `displayName` is `profiles.display_name` — the row `user_badges` cascades
 * from, so this is the owning module answering about its own table rather than
 * a join across a module boundary. It is nullable because a profile may have
 * none, and the console falls back to the id rather than inventing a name.
 *
 * No address and no number: those are `identity`'s encrypted column pair and
 * there is no way to look an account up by them but the blind index, which is
 * exactly why `/users` has a search box and not a browse.
 */
export const BadgeHolderSchema = AdminUserBadgeSchema.extend({
  userId: IdSchema,
  displayName: z.string().nullable(),
}).strict();
export type BadgeHolder = z.infer<typeof BadgeHolderSchema>;

export const BadgeHolderPageSchema = z
  .object({ items: z.array(BadgeHolderSchema), total: z.int().nonnegative() })
  .strict();
export type BadgeHolderPage = z.infer<typeof BadgeHolderPageSchema>;
