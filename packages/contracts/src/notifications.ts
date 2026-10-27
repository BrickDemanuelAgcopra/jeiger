/**
 * Notification vocabulary: channels, trigger families, delivery policy and the
 * shape of one stored `notification_templates` row (`NOT-1`).
 *
 * PDD §12 fixes the pipeline —
 *
 * ```
 * trigger → template lookup → audience → preference & suppression → localization
 * → render → channel fan-out → delay → throttle → provider adapter → log → retry
 * ```
 *
 * — and feature map §32 fixes the columns an administrator edits ("Template →
 * subject → body → localization → trigger → enabled → sender → channel → delay
 * (immediate/scheduled/batched) → audience → frequency → throttle → retry") and
 * the six trigger families the preference screen is grouped by. Neither says
 * what a delay policy, an audience rule or a throttle *is*, so the shapes are
 * written down here, next to the schema, rather than being an emergent property
 * of whatever `apps/api` happens to store.
 *
 * These live in `@jeiger/contracts` because both ends need them: the Super
 * Admin template editor (P32) builds these objects, `apps/api` validates and
 * stores them, and `apps/web`/`apps/mobile` render the preference screen from
 * the same category list (P30, P34).
 *
 * **Rendering does not live here.** Handlebars and MJML are server-side, run in
 * `notification-worker`, and a template body is administrator-supplied input —
 * so it is compiled in exactly one place (`apps/api/src/modules/notification`)
 * and never in a client bundle.
 */

import { z } from 'zod';
import { FEATURE_AUDIENCES } from './feature-keys.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Channels and categories
 * ---------------------------------------------------------------------------
 */

/**
 * The four delivery channels, from `NOT-1` ("email/SMS/push/in-app") and
 * feature map §32's per-category "email/push/SMS/inbox toggles".
 *
 * `voice` is deliberately **not** a fifth channel. PDD §12 and the P09 prompt
 * use a voice call (Telnyx since TASK-111) only as a *fallback for an SMS OTP that did not arrive*,
 * which is a property of the SMS delivery attempt rather than a channel a user
 * has a preference toggle for — a "voice off, SMS on" preference would make the
 * fallback unreachable and an account unverifiable.
 */
export const NOTIFICATION_CHANNELS = ['email', 'sms', 'push', 'inbox'] as const;
export const NotificationChannelSchema = z.enum(NOTIFICATION_CHANNELS);
export type NotificationChannel = z.infer<typeof NotificationChannelSchema>;

/**
 * The trigger families of feature map §32, which are also the categories a
 * user's preferences are keyed by.
 *
 * Exactly the six rows of that table that carry templates. `new` is the feature
 * map's own name for the JEIGER-proprietary triggers — event invitation,
 * counter-proposal, RPS, gifts — and is kept rather than renamed so the mapping
 * back to the document survives.
 *
 * "User preferences" and "Organizer broadcasts" are §32 rows too, but neither
 * is a family: the first is the preference screen itself, and the second is a
 * *sender* capability whose messages land in the `events` category (P88).
 */
export const NOTIFICATION_CATEGORIES = [
  'account',
  'reviews_content',
  'business',
  'events',
  'dating',
  'new',
  /**
   * P90d · §35 row 6's email and push campaigns. **Opt-in everywhere**
   * (PRD §12 q731, decided 2026-09-26): nothing in this family is sent to an
   * account until that account has turned `marketingOptIn` on for it — see
   * {@link NOTIFICATION_OPT_IN_CATEGORIES}.
   */
  'marketing',
] as const;
export const NotificationCategorySchema = z.enum(NOTIFICATION_CATEGORIES);
export type NotificationCategory = z.infer<typeof NotificationCategorySchema>;

/**
 * The families whose messages need **consent**, not merely an unswitched-off
 * channel (P90d · PRD §12 q731).
 *
 * For every other family a channel toggle that is on is enough: the account
 * asked for those messages by using the product. For these, the account's
 * `marketingOptIn` on that family must also be on, and it defaults off — so a
 * fresh account receives nothing from them, in every region. The rule is
 * {@link notificationPreferenceAllows}, the only place it is decided.
 */
export const NOTIFICATION_OPT_IN_CATEGORIES = [
  'marketing',
] as const satisfies readonly NotificationCategory[];

/** Is this family consent-only? */
export function isOptInCategory(category: NotificationCategory): boolean {
  return (NOTIFICATION_OPT_IN_CATEGORIES as readonly string[]).includes(category);
}

/**
 * A BCP-47 language tag, or a bare ISO-639-1 code.
 *
 * Templates are localized per §32, and the seed ships `en`. Kept as a bounded
 * pattern rather than an enum: the set of languages JEIGER serves is a CMS
 * decision (feature map §35, "Content CMS + localization"), and pinning it here
 * would need a deploy to add a market.
 */
export const LocaleSchema = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u, 'Expected a BCP-47 language tag such as "en-GB"');
export type Locale = z.infer<typeof LocaleSchema>;

/*
 * ---------------------------------------------------------------------------
 * Delivery policy — the three admin-editable JSON columns
 * ---------------------------------------------------------------------------
 */

/**
 * `delay_policy` — feature map §32's "delay (immediate/scheduled/batched)".
 *
 * A discriminated union rather than three nullable columns, because the numbers
 * only mean something inside one of the three cases: a `windowMinutes` on an
 * `immediate` template is a value nothing reads, and the next person to edit the
 * row cannot tell whether it is dormant or broken.
 *
 * - `immediate` — enqueue now. What a verification email or an OTP must be.
 * - `scheduled` — enqueue with a fixed delay. "One hour before the event" is
 *   this: the trigger fires when the schedule is computed, not when it lands.
 * - `batched`  — coalesce every trigger for one recipient inside a window into a
 *   single send. What "12 people liked your photo" needs, and the reason the
 *   engine keys a batched job on `(template, recipient, window)`: a second
 *   trigger inside the window must not enqueue a second message.
 */
export const DelayPolicySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('immediate') }),
  z.strictObject({
    kind: z.literal('scheduled'),
    /** Bounded at 30 days: anything longer is a scheduled job, not a delay. */
    delayMinutes: z.int().positive().max(43_200),
  }),
  z.strictObject({
    kind: z.literal('batched'),
    windowMinutes: z.int().positive().max(1_440),
  }),
]);
export type DelayPolicy = z.infer<typeof DelayPolicySchema>;

/** The default when a template states none: send it now. */
export const DEFAULT_DELAY_POLICY: DelayPolicy = Object.freeze({ kind: 'immediate' });

/**
 * `throttle_json` — a ceiling on how fast *this template* may send, across all
 * recipients.
 *
 * Protects the provider and the platform, not the recipient: it is what stops a
 * bad loop or a mass import from spending a month's SendGrid quota in a minute.
 * `null` means unthrottled.
 */
export const ThrottleRuleSchema = z
  .strictObject({
    maxPerWindow: z.int().positive(),
    windowMinutes: z.int().positive().max(1_440),
  })
  .nullable();
export type ThrottleRule = z.infer<typeof ThrottleRuleSchema>;

/**
 * `frequency_cap` — a ceiling on how often *one recipient* may receive this
 * template. Feature map §32's "frequency".
 *
 * Distinct from the throttle above, and both are needed: a throttle of
 * 1 000/hour still lets one unlucky user receive a thousand of them. `null`
 * means uncapped.
 */
export const FrequencyCapSchema = z
  .strictObject({
    max: z.int().positive(),
    windowMinutes: z.int().positive().max(43_200),
  })
  .nullable();
export type FrequencyCap = z.infer<typeof FrequencyCapSchema>;

/**
 * `audience_rule` — which of the recipients a trigger named actually receive it.
 *
 * A *filter*, not a query. The module that fires a trigger knows who it is about
 * (the participant who was invited, the organizer whose event changed); an
 * audience rule lets an administrator narrow that further without a deploy —
 * "this template is live in CA only", "this one is for organizers".
 *
 * The combination rules are `FlagTargeting`'s, deliberately: **AND across
 * dimensions, OR within one, and a dimension the recipient cannot answer does
 * not match.** Two targeting vocabularies with different semantics in one
 * product is how a regionally-gated message eventually goes to everyone.
 */
export const AudienceRuleSchema = z
  .strictObject({
    countries: z.array(CountryCodeSchema).min(1).max(500).optional(),
    locales: z.array(LocaleSchema).min(1).max(200).optional(),
    userTypes: z.array(z.enum(FEATURE_AUDIENCES)).min(1).max(3).optional(),
  })
  .readonly();
export type AudienceRule = z.infer<typeof AudienceRuleSchema>;

/** Matches every recipient the trigger named. */
export const DEFAULT_AUDIENCE_RULE: AudienceRule = Object.freeze({});

/** The dimension names, for tests and the admin console's field list. */
export const AUDIENCE_RULE_DIMENSIONS = [
  'countries',
  'locales',
  'userTypes',
] as const satisfies readonly (keyof AudienceRule)[];

/*
 * ---------------------------------------------------------------------------
 * The stored template
 * ---------------------------------------------------------------------------
 */

/** Upper bounds. A template is copy, not a document store. */
export const MAX_TEMPLATE_SUBJECT_LENGTH = 300;
export const MAX_TEMPLATE_BODY_LENGTH = 64_000;
export const MAX_DEEP_LINK_TEMPLATE_LENGTH = 500;

/**
 * The `deep_link_tpl` column: a **path**, never a full URL.
 *
 * PDD §12 requires every deep link to resolve on both surfaces —
 * `jeiger://…` on mobile and `https://jeiger.com/…` on web — so the template
 * stores the half that differs between messages and the engine supplies the half
 * that differs between surfaces. Storing a whole URL would let one template
 * hard-code one surface, and an administrator editing copy would be choosing a
 * platform without knowing it.
 *
 * A single leading slash, then an allow-list: the unreserved and sub-delimiter
 * characters RFC 3986 permits in a path, plus `{}` for the Handlebars
 * placeholders. That excludes whitespace, control characters, `?`, `#` and a
 * second leading slash by construction — the rendered value is concatenated
 * onto two origins and must not be able to change either — and `..` is refused
 * separately because an allow-list cannot express it.
 */
export const DeepLinkTemplateSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_DEEP_LINK_TEMPLATE_LENGTH)
  .regex(
    /^\/(?!\/)[A-Za-z0-9\-._~%!$&'()*+,;=:@/{}]*$/u,
    'Expected a path beginning with a single "/", not a full URL',
  )
  .refine((value) => !value.includes('..'), 'A deep-link path may not contain ".."');

/**
 * One `notification_templates` row, minus its identity and audit columns.
 *
 * `.strict()` for the same reason `FlagTargeting` is: a typo'd field would
 * otherwise be stored and silently ignored, and a template an administrator
 * believes is throttled but is not is exactly the failure this object exists to
 * prevent.
 */
export const NotificationTemplateRecordSchema = z
  .strictObject({
    /**
     * Empty for the channels that have no subject line (SMS, push, inbox use
     * `title` from the first body line). Required for email, which the API
     * checks against the channel.
     */
    subject: z.string().max(MAX_TEMPLATE_SUBJECT_LENGTH),
    /** Handlebars source. For email it may also be MJML; see the renderer. */
    body: z.string().max(MAX_TEMPLATE_BODY_LENGTH),
    deepLinkTpl: DeepLinkTemplateSchema.nullable(),
    enabled: z.boolean(),
    /**
     * From-identity: an email address for `email`, a sender id or short code for
     * `sms`. `null` falls back to the deployment's configured sender.
     */
    sender: z.string().trim().min(1).max(320).nullable(),
    delayPolicy: DelayPolicySchema,
    audienceRule: AudienceRuleSchema,
    frequencyCap: FrequencyCapSchema,
    throttle: ThrottleRuleSchema,
  })
  .readonly();
export type NotificationTemplateRecord = z.infer<typeof NotificationTemplateRecordSchema>;

/** How a template is addressed: the natural key of the table. */
export const TemplateAddressSchema = z
  .strictObject({
    key: z.string().trim().min(1).max(120),
    channel: NotificationChannelSchema,
    locale: LocaleSchema,
  })
  .readonly();
export type TemplateAddress = z.infer<typeof TemplateAddressSchema>;

/*
 * ---------------------------------------------------------------------------
 * Preferences and suppression
 * ---------------------------------------------------------------------------
 */

/**
 * One `notification_preferences` row: a user's four channel toggles for one
 * category, plus the marketing opt-in feature map §32 lists beside them.
 *
 * `marketingOptIn` is per category rather than global because §32 puts it on the
 * same row as the toggles, and because consent is not transferable between
 * families — agreeing to dating tips is not agreeing to business promotions.
 */
export const NotificationPreferenceSchema = z
  .strictObject({
    category: NotificationCategorySchema,
    email: z.boolean(),
    sms: z.boolean(),
    push: z.boolean(),
    inbox: z.boolean(),
    marketingOptIn: z.boolean(),
  })
  .readonly();
export type NotificationPreference = z.infer<typeof NotificationPreferenceSchema>;

/**
 * What a category resolves to when the user has never touched the screen.
 *
 * On for every channel and **off** for marketing: transactional messages are
 * what the user asked for by using the product, and marketing is what they have
 * to opt into (PRD §8 privacy, GDPR Art. 6(1)(a)). Opting *out* is a row.
 */
export const DEFAULT_PREFERENCE: Omit<NotificationPreference, 'category'> = Object.freeze({
  email: true,
  sms: true,
  push: true,
  inbox: true,
  marketingOptIn: false,
});

/**
 * Does this preference let this message through on this channel? (P90d)
 *
 * - A **transactional** template ignores the toggles (the catalogue marks only
 *   the Account family so); suppression still applies, elsewhere.
 * - An **opt-in** family ({@link NOTIFICATION_OPT_IN_CATEGORIES}) needs the
 *   family's `marketingOptIn` **and** the channel — consent, then the channel
 *   the account agreed to be reached on.
 * - Every other family needs the channel.
 *
 * Pure, so the dispatcher and the campaign fan-out cannot disagree.
 */
export function notificationPreferenceAllows(
  preference: Omit<NotificationPreference, 'category'>,
  channel: NotificationChannel,
  template: { readonly category: NotificationCategory; readonly transactional: boolean },
): boolean {
  if (template.transactional) return true;
  if (isOptInCategory(template.category) && !preference.marketingOptIn) return false;
  return preference[channel];
}

/**
 * Why an address is on the suppression list.
 *
 * `bounce` and `complaint` are the provider's verdict and hold until an operator
 * clears them — continuing to send to either is what gets a sending domain
 * blocklisted. `unsubscribe` is the recipient's, and `manual` is an operator's.
 */
export const SUPPRESSION_REASONS = ['bounce', 'complaint', 'unsubscribe', 'manual'] as const;
export const SuppressionReasonSchema = z.enum(SUPPRESSION_REASONS);
export type SuppressionReason = z.infer<typeof SuppressionReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * Delivery outcome — what `notification_log` records
 * ---------------------------------------------------------------------------
 */

/**
 * The terminal outcome of one delivery attempt on one channel.
 *
 * The "not sent" values are separate on purpose: an operator asking "why did
 * this user not get the email?" is asking exactly which of them it was, and a
 * single `skipped` would leave the log unable to answer.
 */
export const DELIVERY_OUTCOMES = [
  'sent',
  'failed',
  'suppressed',
  'throttled',
  'capped',
  'opted_out',
  'no_template',
  'no_address',
  'out_of_audience',
] as const;
export const DeliveryOutcomeSchema = z.enum(DELIVERY_OUTCOMES);
export type DeliveryOutcome = z.infer<typeof DeliveryOutcomeSchema>;

/*
 * ---------------------------------------------------------------------------
 * The in-app inbox
 * ---------------------------------------------------------------------------
 */

/** One `inbox_items` row, as `/me/notifications` returns it. */
export const InboxItemSchema = z
  .strictObject({
    id: IdSchema,
    templateKey: z.string(),
    category: NotificationCategorySchema,
    title: z.string(),
    body: z.string(),
    /** `https://jeiger.com/…`; `null` when the template carries no deep link. */
    linkWeb: z.string().nullable(),
    /** `jeiger://…` — the same destination on mobile. */
    linkApp: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    readAt: IsoDateTimeSchema.nullable(),
  })
  .readonly();
export type InboxItem = z.infer<typeof InboxItemSchema>;
