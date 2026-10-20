/**
 * Profile vocabulary (`PROF-1`, `PROF-2`, `PROF-5`, `AUTH-5`).
 *
 * Opened by P11 with Date Mode alone: PDD §5.2 puts `dating_enabled` on
 * `profiles`, so the toggle is a profile concept rather than an identity one
 * even though its precondition (a verified phone, `AUTH-2`) is identity's.
 * **P18 · TASK-018 added the profile proper** below the Date Mode section —
 * the unified columns, privacy, badges, stats, completion and the two wire
 * shapes. The *field catalogue* is `profile-fields.ts` and the shape of an
 * answer is `profile-values.ts`; this file is what a profile looks like.
 *
 * **The "off" behaviour is data, not code.** PRD `AUTH-5` asks for a toggle
 * "with defined effect on matches and chats", and the P11 prompt names three
 * effects. Writing them as a config value rather than as `if (!datingEnabled)`
 * branches spread across the dating, match and messaging modules is what lets
 * product change "chats stay readable" to "chats are hidden" without a deploy —
 * and what makes the current answer readable in one place.
 */

import { z } from 'zod';
import { UserBadgeSchema } from './badges.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { ProfileFieldVisibilitySchema } from './profile-fields.js';

/**
 * What turning Date Mode off actually does (config `dating.mode_off_effects`).
 *
 * Three of the four are stated by the P11 prompt: hidden from candidate
 * generation, match timers paused, chats remain readable. The fourth —
 * whether those readable chats can still be *written* to — is not stated
 * anywhere, and it has to have an answer before P67 builds the chat gate, so it
 * is catalogued with a working default of `false` (ADR-018, PRD §12
 * question 21). "Readable" reads as the deliberate opposite of "usable".
 */
export const DatingModeOffEffectsSchema = z
  .object({
    /** The profile is excluded from `people_index` candidate generation (`DATE-2`). */
    hiddenFromCandidates: z.boolean(),
    /** First-move and expiry timers stop counting while the mode is off (`DATE-4`). */
    pauseMatchTimers: z.boolean(),
    /** Existing conversations stay visible; nothing is deleted (`DATE-4`, `SOC-1`). */
    chatsReadable: z.boolean(),
    /** Whether a message can still be sent into those conversations. */
    chatsWritable: z.boolean(),
  })
  .strict();
export type DatingModeOffEffects = z.infer<typeof DatingModeOffEffectsSchema>;

/**
 * `GET /me/mode/dating` — the toggle's state and why it can or cannot move.
 *
 * `canEnable` and `blockedReason` are returned so the settings screen can
 * render "add a phone number to turn this on" without a failed request first.
 * The server still enforces it: the screen's copy and the 403 come from the
 * same rule.
 */
export const DatingModeResponseSchema = z
  .object({
    enabled: z.boolean(),
    canEnable: z.boolean(),
    /**
     * `phone_unverified` (`AUTH-2`), or P70's `selfie_unverified`:
     * `photo_verification_required` is on for the caller's country and the
     * account holds no `photo_verified` badge.
     */
    blockedReason: z.enum(['phone_unverified', 'selfie_unverified']).nullable(),
    changedAt: IsoDateTimeSchema.nullable(),
    /** What is true right now for this user, so a client need not restate it. */
    offEffects: DatingModeOffEffectsSchema,
  })
  .strict();
export type DatingModeResponse = z.infer<typeof DatingModeResponseSchema>;

export const DatingModeUpdateRequestSchema = z.object({ enabled: z.boolean() }).strict();
export type DatingModeUpdateRequest = z.infer<typeof DatingModeUpdateRequestSchema>;

/**
 * The modes a `can()` decision can be gated on (PDD §6 step 3).
 *
 * Three values. It is an enum rather than a bare string because PDD §6's
 * `mode.eligible` covers more than Date Mode — "category venue-capable?" is the
 * other example it gives — and a closed set is what stops the second
 * contributor inventing a name the client has never heard of.
 *
 * `category` is that second example, contributed by `modules/taxonomy` (`TAX-4`)
 * as `category_feature_eligibility`. It is a *mode* in the same sense Date Mode
 * is: a property of the subject that decides whether a capability applies at
 * all, asked before the plan because "restaurants do not have a portfolio" is
 * not an upselling opportunity.
 *
 * `restriction` is the third, contributed by `modules/trust` (`TS-2`, P25) as
 * feature map §31's "restrict … event creation". It belongs at step 3 for the
 * same reason the other two do, and the reason is sharpest here: an account
 * that has been restricted for harassment must not be shown an upgrade prompt.
 * PDD §6 closes `DENY_REASONS`, so a restriction that denied at any other step
 * would have to borrow a reason that means something else.
 *
 * `verification` is the fourth (P70, `VER-1`), contributed by `modules/profile`:
 * where `photo_verification_required` is on for the caller's country, every
 * capability Date Mode gates also needs a photo verification. A dater who
 * turned the mode on before their region opted in is refused here, with a
 * reason that tells the client to verify rather than to turn Date Mode on.
 */
export const USER_MODES = ['dating', 'category', 'restriction', 'verification'] as const;
export const UserModeSchema = z.enum(USER_MODES);
export type UserMode = z.infer<typeof UserModeSchema>;

/*
 * ===========================================================================
 * The profile proper (P18 · TASK-018) — `PROF-1`, `PROF-2`, `PROF-5`
 * ===========================================================================
 *
 * PDD §5.2 splits the profile in two and this file follows the split exactly:
 *
 * - `profiles(user_id, display_name, bio, home_location_id, language,
 *   dating_enabled, completion_pct)` is the **unified** profile of `PROF-1`,
 *   and it is columns. It is also the *business owner/rep* profile — feature
 *   map §2's Business column for that row reads "Owner/rep profile", which is
 *   this one, served to a business principal.
 * - `profile_field_values(user_id, field_id, value_json, visibility)` is the
 *   **dating extension** of `PROF-2`, and it is rows against P16's catalogue.
 *   Adding "star sign" is an administrator writing a `profile_fields` row, not
 *   a migration.
 *
 * Everything below is one of those two, or the four things `PROF-5` and the
 * feature map hang off them: privacy, badges, stats and completion.
 */

/**
 * Who may open a conversation with this account (`PROF-5`, feature map §2).
 *
 * Four values because feature map §2 writes "DM controls" and `SOC-1` gives the
 * platform exactly three relations to a stranger: matched, friends, neither.
 * `none` is the fourth and is not the same as being unreachable — a business
 * thread and a notification still arrive; it is *unsolicited* messages this
 * stops.
 *
 * The control is stored here and **enforced in `modules/social`** (P24), which
 * owns messaging. Storing it beside the rest of the profile's privacy is what
 * lets one screen show all of it; enforcing it here would mean this module
 * knowing what a conversation is.
 */
export const DM_CONTROLS = ['anyone', 'matches', 'friends', 'none'] as const;
export const DmControlSchema = z.enum(DM_CONTROLS);
export type DmControl = z.infer<typeof DmControlSchema>;

/**
 * `profiles.privacy_json` — `PROF-5`'s privacy settings.
 *
 * One JSON column rather than four boolean ones, for the reason
 * `dating.mode_off_effects` is one config row: feature map §2 names three
 * settings today and its Super Admin column promises "Privacy defaults & rule
 * config", so the set grows. What is **not** here is field-level privacy —
 * that is `profile_field_values.visibility`, one value per answer, which is
 * where PDD §5.2 puts it and the only place it can express "ethnicity hidden,
 * occupation public".
 *
 * Every flag ships in the direction that shows less. A privacy default that
 * shipped permissive would publish, once, something a user never chose to
 * publish — and no later fix un-publishes it.
 */
export const ProfilePrivacySchema = z
  .object({
    /** Feature map §2 ("hide groups/interests"); the groups half, read by P42. */
    hideGroups: z.boolean(),
    /** The interests half. Hides the interest-family answers from a preview. */
    hideInterests: z.boolean(),
    /** Feature map §2 ("DM controls"); enforced by `modules/social` (P24). */
    dmControl: DmControlSchema,
    /** Feature map §2 ("Member-since, RSVP count, review count, stats"). */
    hideStats: z.boolean(),
    /**
     * `RPS-7`'s opt-out (P64): never listed on a leaderboard. Own statistics
     * and history are unaffected — the board is the one surface that names
     * a person to strangers without their taking part in anything.
     */
    hideFromLeaderboard: z.boolean(),
    /**
     * `PROF-6`'s sharing flag (P87d): may somebody else hand out a link to
     * this profile?
     *
     * An `allow` among four `hide`s, and the name is the decision. The others
     * withdraw something already happening to content the person wrote; this
     * one governs an act a **third party** performs — so the question it
     * answers is "may they", not "is mine shown", and a screen that asked
     * "hide my profile from recommendations?" would be asking something else.
     *
     * It is the *subject's* setting, which also makes sharing your own
     * profile your own switch: `POST /profiles/:userId/recommendations` asks
     * it of whoever the link is about, and that is the same person when you
     * share yourself.
     */
    allowProfileSharing: z.boolean(),
  })
  .strict();
export type ProfilePrivacy = z.infer<typeof ProfilePrivacySchema>;

/**
 * What a profile that has never been edited privately looks like.
 *
 * `dmControl: 'anyone'` is the one value here that is *not* the most private
 * choice, and it is deliberate: `SOC-1` and the dating surfaces are built on
 * people being able to open a conversation, and a platform that shipped `none`
 * would deliver a product where no first message is possible until every user
 * changes a setting. The three that hide things ship hiding nothing, because
 * they hide content the user has to have written first.
 *
 * `allowProfileSharing: true` is the second exception and the argument is the
 * same shape (P87d). A recommendation link discloses nothing a signed-in
 * account could not already read — `GET /profiles/:userId` needs a session and
 * the link's own read answers two display names — so shipping it off would
 * withhold no disclosure, and would deliver a feature that works for nobody
 * until every user changes a setting. What keeps `PROF-6` closed on a fresh
 * install is the `profile_recommendations` flag, which ships off; this row is
 * how one person opts out of something the platform is otherwise doing.
 */
export const DEFAULT_PROFILE_PRIVACY: ProfilePrivacy = Object.freeze({
  hideGroups: false,
  hideInterests: false,
  dmControl: 'anyone',
  hideStats: false,
  hideFromLeaderboard: false,
  allowProfileSharing: true,
});

/**
 * The privacy a profile row starts with when the **platform** creates it at
 * registration (TASK-125, PRD §12 q678, q684), rather than the person writing
 * one.
 *
 * A row makes `/u/:userId` answer instead of "Page not found" (q684), so it
 * must not show more than the absent row did. It is the most private setting
 * that still lets `PROFILE_NAMES` name the person in an invitation and lets a
 * recommendation link name them:
 *
 * - the four that hide things hide them, because groups, game stats and a
 *   leaderboard place exist without the person writing anything;
 * - `dmControl` and `allowProfileSharing` keep `DEFAULT_PROFILE_PRIVACY`'s
 *   values, which an account with no row already resolves to: turning DMs or
 *   sharing off would take away what such an account has today, and a
 *   recommendation link cannot name a person whose sharing is off.
 *
 * The person changes any of it in their privacy settings.
 */
export const NEW_ACCOUNT_PROFILE_PRIVACY: ProfilePrivacy = Object.freeze({
  hideGroups: true,
  hideInterests: true,
  dmControl: DEFAULT_PROFILE_PRIVACY.dmControl,
  hideStats: true,
  hideFromLeaderboard: true,
  allowProfileSharing: DEFAULT_PROFILE_PRIVACY.allowProfileSharing,
});

/**
 * How a viewer stands to the profile they are looking at.
 *
 * Three values, which is exactly what `profile_field_values.visibility` can
 * distinguish: yourself, someone you matched with, everyone else. A `friend`
 * relation is deliberately *not* a fourth: `PROF-5`'s field-level privacy scale
 * is `public | matches | hidden`, and adding an audience the visibility column
 * cannot name would create a question no stored value answers.
 *
 * `match` is resolved by a contributor (`modules/profile/privacy`) because
 * `matches` is P65's table. Until that prompt registers one, every viewer but
 * the owner resolves to `stranger` — the failure direction that shows less.
 */
export const VIEWER_RELATIONS = ['self', 'match', 'stranger'] as const;
export const ViewerRelationSchema = z.enum(VIEWER_RELATIONS);
export type ViewerRelation = z.infer<typeof ViewerRelationSchema>;

/** One answered catalogue field, as the owner sees it. */
export const ProfileFieldValueViewSchema = z
  .object({
    fieldKey: z.string(),
    /** `value_json`, shaped by the field's type — see `profile-values.ts`. */
    value: z.unknown(),
    visibility: ProfileFieldVisibilitySchema,
    /** Derived from the key; on the wire so a client renders show/hide. */
    sensitive: z.boolean(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ProfileFieldValueView = z.infer<typeof ProfileFieldValueViewSchema>;

/** Writing one answer: the value, and optionally who may see it. */
export const ProfileFieldValueWriteSchema = z
  .object({
    value: z.unknown(),
    /**
     * Omitted means "leave it as it is", and on a first write that is the
     * field's catalogued `visibilityDefault` — which is `hidden` for all four
     * sensitive fields, so answering ethnicity does not publish it.
     */
    visibility: ProfileFieldVisibilitySchema.optional(),
  })
  .strict();
export type ProfileFieldValueWrite = z.infer<typeof ProfileFieldValueWriteSchema>;

/**
 * One activity statistic (feature map §2: member-since, RSVP count, review
 * count).
 *
 * `value` is a string because the three are not one type — a date and two
 * counts — and a client renders rather than computes them. Which statistics
 * exist at all is `ProfileStatRegistry`: `identity` contributes `member_since`,
 * P22 `review_count`, P48 `rsvp_count`, and one nobody contributed is absent
 * rather than zero. Which are *shown* is `profile.visible_stats`.
 */
export const ProfileStatSchema = z.object({ key: z.string(), value: z.string() }).strict();
export type ProfileStat = z.infer<typeof ProfileStatSchema>;

/*
 * ---------------------------------------------------------------------------
 * Completion (feature map §2 "Completion rules engine")
 * ---------------------------------------------------------------------------
 */

/** One thing that counts towards the percentage, and whether it is done. */
export const ProfileCompletionElementSchema = z
  .object({
    key: z.string(),
    weight: z.number().positive(),
    complete: z.boolean(),
  })
  .strict();
export type ProfileCompletionElement = z.infer<typeof ProfileCompletionElementSchema>;

export const ProfileCompletionSchema = z
  .object({
    pct: z.int().min(0).max(100),
    elements: z.array(ProfileCompletionElementSchema),
    /**
     * Catalogue fields that are required and unanswered.
     *
     * Reported rather than enforced on write: requiredness binds while Date
     * Mode is on, and a validator that refused the *first* edit of an empty
     * profile would make it unfillable. What is refused is clearing one — see
     * `modules/profile/fields`.
     */
    missingRequired: z.array(z.string()),
  })
  .strict();
export type ProfileCompletion = z.infer<typeof ProfileCompletionSchema>;

/**
 * The rules engine, as a pure function.
 *
 * **An unweighted element weighs one.** `profile.completion_weights` ships
 * empty, which makes every applicable element weigh the same — the only
 * weighting that expresses no product preference, and therefore the one default
 * that is not a guess (PRD §12 question 8's rule is that a *ranking* weight
 * gets none; this is the absence of a ranking). An administrator writes
 * `{"bio": 3}` and the bio becomes worth three ordinary elements.
 *
 * **A weight of zero removes an element** rather than making it worth nothing
 * and still listed: that is what an administrator means by writing it, and a
 * zero-weight element left in the list would show as permanently incomplete.
 *
 * **The percentage is floored, and 100 is exact.** `Math.round` would show a
 * profile with one thing left to do as complete, which is the one number here
 * that has to be true.
 */
export function computeProfileCompletion(
  elements: readonly { key: string; complete: boolean }[],
  weights: Readonly<Record<string, number>> = {},
): { pct: number; elements: ProfileCompletionElement[] } {
  const weighted = elements
    .map((element) => ({
      key: element.key,
      complete: element.complete,
      weight: weights[element.key] ?? 1,
    }))
    .filter((element) => element.weight > 0);

  const total = weighted.reduce((sum, element) => sum + element.weight, 0);
  if (total === 0) return { pct: 0, elements: [] };

  const done = weighted.reduce((sum, element) => sum + (element.complete ? element.weight : 0), 0);

  return { pct: done === total ? 100 : Math.floor((done / total) * 100), elements: weighted };
}

/*
 * ---------------------------------------------------------------------------
 * The wire shapes
 * ---------------------------------------------------------------------------
 */

/** The unified columns, shared by the owner's view and the public one. */
const publicProfileFields = {
  userId: IdSchema,
  displayName: z.string().nullable(),
  bio: z.string().nullable(),
  homeLocationId: IdSchema.nullable(),
  language: z.string().nullable(),
  badges: z.array(UserBadgeSchema),
  stats: z.array(ProfileStatSchema),
} as const;

/**
 * `GET /me/profile` — everything, including what nobody else can see.
 *
 * `fields` carries every answer with its visibility, because the owner is
 * editing them; `ProfilePreviewSchema` below carries only what survives the
 * privacy rules. Two schemas rather than one with optional halves, so a handler
 * cannot accidentally return the private one from the public route.
 */
export const ProfileSchema = z
  .object({
    ...publicProfileFields,
    datingEnabled: z.boolean(),
    privacy: ProfilePrivacySchema,
    fields: z.array(ProfileFieldValueViewSchema),
    completion: ProfileCompletionSchema,
    spotifyConnectedAt: IsoDateTimeSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ProfileView = z.infer<typeof ProfileSchema>;

/**
 * `GET /profiles/:userId` — the profile as somebody else sees it (`PROF-4`).
 *
 * The same shape the preview endpoint returns to the owner, so "preview as
 * others see it" is literally the public route answered with the owner's own id
 * and a forced relation — not a second rendering that could disagree with the
 * real one.
 *
 * `viewerRelation` is echoed so a client can label the preview. There is no
 * `privacy` here and no `visibility` on a field: a viewer learns what they may
 * see, never what was hidden from them, because "this profile has an ethnicity
 * you cannot see" is itself a disclosure.
 */
export const ProfilePreviewSchema = z
  .object({
    ...publicProfileFields,
    viewerRelation: ViewerRelationSchema,
    fields: z.array(z.object({ fieldKey: z.string(), value: z.unknown() }).strict()),
    completionPct: z.int().min(0).max(100),
  })
  .strict();
export type ProfilePreview = z.infer<typeof ProfilePreviewSchema>;

/**
 * `PATCH /me/profile` — the unified columns and the privacy block.
 *
 * Not the catalogue answers: those go through `/me/profile/fields/:key`, one at
 * a time, because each is validated against a different field and a partial
 * failure in a batch would leave a client unable to say which answer was
 * refused. Not `completionPct` or `datingEnabled` either — the first is
 * computed and the second is `/me/mode/dating`, whose `AUTH-2` precondition a
 * profile edit must not be able to route around.
 *
 * `null` clears; omitted leaves alone. The length and character rules are
 * config (`profile.display_name_*`, `profile.bio_max_length`) and enforced in
 * the service, so this schema states only what cannot be configured away.
 */
export const ProfileUpdateSchema = z
  .object({
    displayName: z.string().trim().nullish(),
    bio: z.string().trim().nullish(),
    homeLocationId: IdSchema.nullish(),
    language: z.string().trim().min(2).max(35).nullish(),
    privacy: ProfilePrivacySchema.partial().optional(),
  })
  .strict();
export type ProfileUpdate = z.infer<typeof ProfileUpdateSchema>;

/**
 * Why a display name was refused.
 *
 * Named rather than a bare message so a client can word its own, and closed so
 * the set of naming rules is legible in one place: feature map §2 gives the
 * Super Admin "naming/bio rules" and these three are what the config keys
 * express.
 */
export const DISPLAY_NAME_ISSUES = ['too_short', 'too_long', 'invalid_characters'] as const;
export const DisplayNameIssueSchema = z.enum(DISPLAY_NAME_ISSUES);
export type DisplayNameIssue = z.infer<typeof DisplayNameIssueSchema>;

/**
 * Apply the configured naming rules to a display name.
 *
 * Pure and shared, so the form and the server refuse the same names. The rules
 * arrive as arguments because every one of them is a config row: a length
 * written into this file is a rule nobody could change without a deploy, which
 * is what CLAUDE.md forbids.
 */
export function checkDisplayName(
  name: string,
  rules: { minLength: number; maxLength: number; pattern: string },
): DisplayNameIssue | null {
  const trimmed = name.trim();
  if (trimmed.length < rules.minLength) return 'too_short';
  if (trimmed.length > rules.maxLength) return 'too_long';
  // `u` so the pattern's character classes mean what an administrator writing
  // `\p{L}` expects. It is not anchored here: anchoring is the administrator's
  // to write, which is what lets a rule be a substring ban as well as a
  // whole-name shape.
  return new RegExp(rules.pattern, 'u').test(trimmed) ? null : 'invalid_characters';
}
