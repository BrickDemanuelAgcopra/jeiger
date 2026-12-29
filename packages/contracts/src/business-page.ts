/**
 * `PAGE-1` — what a business buys to improve its page, what it publishes on
 * it, and the branding and sponsor logos a group shows (feature map §25;
 * P82 · TASK-082a; ADR-090).
 *
 * Five features share one file because they share one property: each is a rule
 * that **two surfaces apply to the same row** — the API deciding what a public
 * read carries, and (in TASK-082b) a console drawing the control that writes
 * it. The bar CLAUDE.md sets for moving a rule here is whether a second copy
 * could *decide differently*, and every function below would:
 *
 *  - {@link pageUpgradesFor} answers "is the logo on?" from `can()`'s verdicts.
 *    A console that re-derived it from a plan name would be the plan
 *    conditional the absolute prohibitions forbid.
 *  - {@link nextPostStatus} is the post lifecycle. The service applies it under
 *    the row lock and the console draws its buttons from it, so a screen can
 *    never offer a transition the service would refuse (the P81b rule).
 *  - {@link postScheduleViolations} is the scheduling rule, and the scheduler,
 *    the write route and the form all ask it.
 *  - {@link resolveCustomCta} keeps a custom CTA inside the closed set of
 *    things a business page button can already do.
 *  - {@link sponsorTransitionAllowed} is the approval machine an organizer's
 *    write and an administrator's decision both apply.
 *
 * ## The custom CTA is a label, not a destination
 *
 * Feature map §25 sells a "custom CTA" and PRD §12 q503 has already decided
 * that **a click goes to JEIGER, never off-platform**. So a custom CTA names
 * one of `BUSINESS_ACTIONS` — the closed catalogue `BIZ-5` already fixed — and
 * supplies the wording. It cannot carry a URL, which means it cannot become an
 * unmoderated outbound link on a public page; and a CTA whose action this
 * listing cannot offer (no phone number, no reservations attribute, a venue
 * capability that lapsed) does not render, because {@link resolveCustomCta}
 * asks the same `resolveBusinessActions` the rest of the action row does.
 *
 * ## What `branding` turns on, and why there is no second key
 *
 * Feature map §25 lists logo, custom CTA and photo slideshow as separate line
 * items of the "Upgrade package", but §29's entitlement matrix — the list
 * `FEATURE_KEYS` was built from — names none of them. The catalogued
 * **`branding`** key, whose audience is `['business', 'organizer']` and which
 * gated nothing before P82, is what turns them on: on a business it is the
 * logo, the custom CTA and the slideshow; on a group it is the logo and the
 * header. Inventing `page.logo` would put a key in the matrix no document asks
 * for. Whether the line items should be separately sellable is PRD §12 q544.
 *
 * **"Remove competitor ads" built nothing here until TASK-314.** `AD_PLACEMENTS`
 * had no `business_page` entry, so there was no competitor placement to remove
 * (PRD §12 q503). It has one now (`ADS-4`, q1515); the right that removes it
 * from one listing's page is the Enhanced profile's (`PAGE-2`, TASK-326).
 * `ads.free` is a different thing: it hides advertising from the *viewer*.
 *
 * ## Publication and review are two columns, not one
 *
 * The `ad_campaigns` split: `status` is where the post is in its life, and
 * `review_status` is what a moderator said about it. One column carrying both
 * would make "approved" and "published" the same fact, and a post that was
 * approved, published, expired and re-scheduled would have to forget its
 * review to move. `business.post_review_mode` decides whether a submission
 * waits for a person; it ships **`auto`**, unlike `ads.review_mode`, because a
 * post appears on the business's own page rather than on other people's
 * surfaces, its photos already pass the `MED-1` pipeline, and a queue nobody
 * staffs would make the feature unusable on day one. One config write turns it
 * to `manual` (PRD §12 q547).
 *
 * ## What is deliberately *not* here
 *
 * No copy and no href — the §9 rule. No feed placement: a published post
 * announces `business.post_published` and reaches its followers through the
 * notification engine, because JEIGER's home feed is a product masonry and
 * there is no activity feed for a post to land in (PRD §12 q546).
 */

import { z } from 'zod';

import {
  BUSINESS_ACTIONS,
  resolveBusinessActions,
  type BusinessAction,
  type BusinessActionContext,
  type BusinessActionOutcome,
} from './business-actions.js';
import type { FieldError } from './errors.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/**
 * `BusinessAction` as a schema.
 *
 * Declared here rather than in `business-actions.ts`, which is deliberately
 * zod-free — it is imported by `apps/mobile`, and a pure table of types costs
 * that bundle nothing.
 */
export const BusinessActionSchema = z.enum(BUSINESS_ACTIONS);

/*
 * ---------------------------------------------------------------------------
 * 1. Page upgrades (feature map §25 row 1)
 * ---------------------------------------------------------------------------
 */

/**
 * The upgrades a page carries, as the public read reports them.
 *
 * Booleans rather than a plan name, because a client that knew the plan would
 * eventually branch on it. `verifiedLicense` is not a plan cell at all — it is
 * `businesses.license_verified_at`, decided by the §30 verification workflow —
 * but it belongs in the same object because §25 sells it in the same package
 * and a page asks one question.
 */
export const PageUpgradesSchema = z
  .object({
    /** `can('branding')`: the logo, the custom CTA and the slideshow. */
    branding: z.boolean(),
    /** `can('highlights')`: the listing may select from `business.highlight_keys`. */
    highlights: z.boolean(),
    /** A live licence verification. Never a plan decision. */
    verifiedLicense: z.boolean(),
    /** `can('portfolio')` — which includes the TAX-4 category rule at step 3. */
    portfolio: z.boolean(),
  })
  .strict();
export type PageUpgrades = z.infer<typeof PageUpgradesSchema>;

/**
 * The verdicts {@link pageUpgradesFor} turns into upgrades.
 *
 * Deliberately not `Decision` — this must be callable from a console that only
 * ever saw booleans as well as from the API that has the whole decision. A
 * verdict that could not be obtained is `false`: an upgrade nobody could
 * confirm does not render, which is the safe end of a question about what a
 * public page shows.
 */
export interface PageUpgradeVerdicts {
  readonly brandingAllowed: boolean;
  readonly highlightsAllowed: boolean;
  readonly portfolioAllowed: boolean;
  readonly licenseVerifiedAt: string | null;
}

/** The one place "is the logo on?" is answered. */
export function pageUpgradesFor(verdicts: PageUpgradeVerdicts): PageUpgrades {
  return {
    branding: verdicts.brandingAllowed,
    highlights: verdicts.highlightsAllowed,
    verifiedLicense: verdicts.licenseVerifiedAt !== null,
    portfolio: verdicts.portfolioAllowed,
  };
}

/**
 * A business's custom call to action: one of `BIZ-5`'s buttons, reworded.
 *
 * `.strict()`, so a client that tries to smuggle a `url` in gets a 400 rather
 * than a silently ignored field.
 */
export const CustomCtaSchema = z
  .object({
    action: BusinessActionSchema,
    /** What the button says. Rendered as text, never as markup. */
    label: z.string().trim().min(1).max(40),
  })
  .strict();
export type CustomCta = z.infer<typeof CustomCtaSchema>;

/**
 * Which actions may be promoted to a custom CTA.
 *
 * `save` and `share` are excluded: they are the page's own chrome rather than
 * something the business offers, and a "Save" button reworded by the business
 * would be a control that lies about what it does.
 */
export const CUSTOM_CTA_ACTIONS: readonly BusinessAction[] = BUSINESS_ACTIONS.filter(
  (action) => action !== 'save' && action !== 'share',
);

/** Structured refusals for a custom CTA write. */
export function customCtaViolations(cta: CustomCta | null, path = 'cta'): readonly FieldError[] {
  if (cta === null) return [];
  if (!CUSTOM_CTA_ACTIONS.includes(cta.action)) {
    return [
      {
        path: `${path}.action`,
        code: 'cta_action_not_promotable',
        message: 'That button is the page’s own, not something a business offers.',
      },
    ];
  }
  return [];
}

/**
 * What the page actually draws for a custom CTA — `null` when it draws none.
 *
 * Two different things can silence it: the listing may not hold `branding` (the
 * upgrade is not bought), or the action it names may not be available on this
 * listing. Either way the page falls back to the ordinary action row rather
 * than rendering a button that cannot work.
 */
export function resolveCustomCta(
  cta: CustomCta | null,
  upgrades: Pick<PageUpgrades, 'branding'>,
  context: BusinessActionContext,
): { readonly action: BusinessAction; readonly label: string } | null {
  if (cta === null || !upgrades.branding) return null;
  if (customCtaViolations(cta).length > 0) return null;

  const outcomes: Readonly<Record<BusinessAction, BusinessActionOutcome>> =
    resolveBusinessActions(context);
  // `upgrade` and `signin` both still draw a button — one prompts, the other
  // sends the viewer to sign in — so only `hide` silences the CTA.
  return outcomes[cta.action] === 'hide' ? null : { action: cta.action, label: cta.label };
}

/**
 * What `PATCH /businesses/:businessId/page` answers with.
 *
 * The three columns `branding` turns on, echoed back as they now stand —
 * which is what lets the dashboard re-render from the write instead of
 * re-reading the listing. The API's handler declared only two of the three
 * until P82b; `cta` was on the wire and out of the document.
 */
export const BusinessPageBrandingSchema = z
  .object({
    logoMediaId: IdSchema.nullable(),
    cta: CustomCtaSchema.nullable(),
    slideshowMediaIds: z.array(IdSchema),
  })
  .strict();
export type BusinessPageBranding = z.infer<typeof BusinessPageBrandingSchema>;

/*
 * ---------------------------------------------------------------------------
 * 2. Business posts (feature map §25 row 2 — Yelp "Connect")
 * ---------------------------------------------------------------------------
 */

/**
 * §25 row 2's four kinds, verbatim: "updates, promotions, seasonal, new
 * products".
 *
 * A kind is presentation and audience, never permission: all four are written
 * by `permission.marketing.manage` and none is a plan cell, because §29's
 * matrix does not name posts (PRD §12 q545).
 */
export const BUSINESS_POST_KINDS = ['update', 'promotion', 'seasonal', 'new_product'] as const;
export const BusinessPostKindSchema = z.enum(BUSINESS_POST_KINDS);
export type BusinessPostKind = z.infer<typeof BusinessPostKindSchema>;

/**
 * Where the post is in its life.
 *
 * `removed` is a **tombstone**, the P50 shape: the row survives so a case and
 * an audit trail still point at something, and the body is cleared. `expired`
 * is reached without anybody deciding anything, which is why it is a status
 * rather than a view — a sweep computing it would have to agree with the public
 * read's `WHERE`, and two definitions of "live" drift.
 */
export const BUSINESS_POST_STATUSES = [
  'draft',
  'scheduled',
  'published',
  'expired',
  'removed',
] as const;
export const BusinessPostStatusSchema = z.enum(BUSINESS_POST_STATUSES);
export type BusinessPostStatus = z.infer<typeof BusinessPostStatusSchema>;

/** The only status the public read returns. */
export const PUBLIC_BUSINESS_POST_STATUSES: readonly BusinessPostStatus[] = ['published'];

/**
 * What a moderator said, in its own column — the `ad_campaigns` split.
 *
 * `pending` is the state a submission sits in while `business.post_review_mode`
 * is `manual`; with `auto` (the shipped default) a submission is stamped
 * `approved` and this column never gates anything.
 */
export const BUSINESS_POST_REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const BusinessPostReviewStatusSchema = z.enum(BUSINESS_POST_REVIEW_STATUSES);
export type BusinessPostReviewStatus = z.infer<typeof BusinessPostReviewStatusSchema>;

export const BUSINESS_POST_REVIEW_MODES = ['auto', 'manual'] as const;
export const BusinessPostReviewModeSchema = z.enum(BUSINESS_POST_REVIEW_MODES);
export type BusinessPostReviewMode = z.infer<typeof BusinessPostReviewModeSchema>;

/** The review a submission starts in, given the platform's posture. */
export function initialReviewStatus(mode: BusinessPostReviewMode): BusinessPostReviewStatus {
  return mode === 'auto' ? 'approved' : 'pending';
}

/** What can be done to a post. */
export const BUSINESS_POST_ACTIONS = [
  /** The author saves it without choosing a time. */
  'save_draft',
  /** The author sets a `publishAt` in the future. */
  'schedule',
  /** The author publishes now, or the scheduler's job arrives. */
  'publish',
  /** `expiresAt` passed. Only the scheduler and the sweep do this. */
  'expire',
  /** The author takes it down, or Trust & Safety does. */
  'remove',
] as const;
export const BusinessPostActionSchema = z.enum(BUSINESS_POST_ACTIONS);
export type BusinessPostAction = z.infer<typeof BusinessPostActionSchema>;

/**
 * The transition table — the whole lifecycle in one object.
 *
 * `undefined` means the action is refused from that status. The service applies
 * this under the row lock and TASK-082b's console derives its buttons from it,
 * so a screen cannot offer a transition the service would refuse; a
 * hand-written list of buttons agrees today and drifts on the next transition
 * (the P81b lesson).
 *
 * Two entries are worth reading twice:
 *  - `published → publish` is **`undefined`**, which is what makes a redelivered
 *    scheduler job a refusal rather than a second announcement.
 *  - `expired → schedule` is allowed: a seasonal post is re-run next year by
 *    giving it new dates, and forcing a copy would lose its stats and its case
 *    history.
 */
export const BUSINESS_POST_TRANSITIONS: Readonly<
  Record<BusinessPostStatus, Partial<Record<BusinessPostAction, BusinessPostStatus>>>
> = {
  draft: { save_draft: 'draft', schedule: 'scheduled', publish: 'published', remove: 'removed' },
  scheduled: {
    save_draft: 'draft',
    schedule: 'scheduled',
    publish: 'published',
    remove: 'removed',
  },
  published: { expire: 'expired', remove: 'removed' },
  expired: { schedule: 'scheduled', publish: 'published', remove: 'removed' },
  // A tombstone is the end. Re-publishing removed content would make a Trust &
  // Safety takedown a suggestion.
  removed: {},
};

/** The status this action reaches, or `undefined` when it is refused. */
export function nextPostStatus(
  from: BusinessPostStatus,
  action: BusinessPostAction,
): BusinessPostStatus | undefined {
  return BUSINESS_POST_TRANSITIONS[from][action];
}

/** Every action allowed from a status, in catalogue order. The console's buttons. */
export function postActionsFrom(from: BusinessPostStatus): readonly BusinessPostAction[] {
  return BUSINESS_POST_ACTIONS.filter((action) => nextPostStatus(from, action) !== undefined);
}

/**
 * May this post go live?
 *
 * Publication has two gates and they fail differently: the transition table
 * says whether the *lifecycle* allows it, and the review column says whether a
 * moderator has. A scheduled post whose review is still `pending` when its
 * instant arrives must **not** publish and must not fail silently either — the
 * processor logs it and leaves the row scheduled, so an administrator deciding
 * the queue publishes it (PRD §12 q547).
 */
export function postPublishable(
  status: BusinessPostStatus,
  review: BusinessPostReviewStatus,
): { readonly ok: true } | { readonly ok: false; readonly reason: 'status' | 'review' } {
  if (nextPostStatus(status, 'publish') === undefined) return { ok: false, reason: 'status' };
  if (review !== 'approved') return { ok: false, reason: 'review' };
  return { ok: true };
}

/** The scheduling window a write proposes. */
export interface PostSchedule {
  readonly publishAt: Date | null;
  readonly expiresAt: Date | null;
}

/** Bounds the caller reads from config, so no number is written here. */
export interface PostScheduleBounds {
  readonly now: Date;
  /** `business.post_max_schedule_days` — how far ahead a post may be queued. */
  readonly maxScheduleDays: number;
  /** `business.post_max_live_days` — how long a published post may stay up. */
  readonly maxLiveDays: number;
}

const MS_PER_DAY = 86_400_000;

/**
 * Everything wrong with a proposed schedule, as structured field errors.
 *
 * Returned rather than thrown, one entry per problem, because TASK-082b's form
 * renders each message beside the input it belongs to (the P52 rule).
 *
 * A `publishAt` in the past is **not** an error: "publish now" is the ordinary
 * case, and refusing an instant a few seconds stale because the request spent
 * them in flight would be a form that fails at random. The service treats a
 * past instant as immediate — see {@link publishDueAt}.
 */
export function postScheduleViolations(
  schedule: PostSchedule,
  bounds: PostScheduleBounds,
): readonly FieldError[] {
  const errors: FieldError[] = [];
  const { publishAt, expiresAt } = schedule;

  if (publishAt !== null) {
    const horizon = bounds.now.getTime() + bounds.maxScheduleDays * MS_PER_DAY;
    if (publishAt.getTime() > horizon) {
      errors.push({
        path: 'publishAt',
        code: 'publish_at_too_far',
        message: `A post can be scheduled at most ${String(bounds.maxScheduleDays)} days ahead.`,
      });
    }
  }

  if (expiresAt !== null) {
    // The instant it goes live, which is what the window is measured from: a
    // post published now and expiring in an hour is a one-hour post whether or
    // not `publishAt` was supplied.
    const live = publishAt ?? bounds.now;
    if (expiresAt.getTime() <= live.getTime()) {
      errors.push({
        path: 'expiresAt',
        code: 'expires_before_publish',
        message: 'A post cannot expire before it is published.',
      });
    } else if (expiresAt.getTime() - live.getTime() > bounds.maxLiveDays * MS_PER_DAY) {
      errors.push({
        path: 'expiresAt',
        code: 'expires_too_late',
        message: `A post can stay up for at most ${String(bounds.maxLiveDays)} days.`,
      });
    }
  }

  return errors;
}

/**
 * When the scheduler should wake for this post, or `null` for "publish now".
 *
 * The one rule the write route, the scheduler and the processor all apply, so
 * the instant a job carries and the instant the row claims are computed the
 * same way. A `publishAt` at or before `now` is immediate: the caller publishes
 * inline rather than enqueuing a job for the past.
 */
export function publishDueAt(schedule: PostSchedule, now: Date): Date | null {
  if (schedule.publishAt === null) return null;
  return schedule.publishAt.getTime() > now.getTime() ? schedule.publishAt : null;
}

/**
 * The idempotency key for a post's delayed job.
 *
 * **The instant is part of the key, and that is the whole point.**
 * `QueueService.add` turns an `idempotencyKey` into BullMQ's `jobId`
 * (`infra/queue/job-options.ts`), and BullMQ *silently ignores* an `add` whose
 * `jobId` already exists. Keyed on the post alone, moving `publishAt` would be
 * a no-op with no error anywhere and the post would fire at the old instant.
 * Keyed on the instant too, a reschedule enqueues a second job and the first
 * finds a `publish_at` that no longer matches and does nothing — the
 * `NegotiationService.scheduleInviteExpiry` property, verbatim.
 */
export function postJobKey(postId: string, kind: 'publish' | 'expire', at: Date): string {
  return `business-post:${postId}:${kind}:${at.toISOString()}`;
}

/**
 * Where a post lives on the consumer web.
 *
 * A **path**, not a URL, for the reason `reservationPath` records: the seeded
 * `deep_link_tpl` is a path so each surface can put its own origin in front,
 * and `DeepLinkTemplateSchema` reads a whole URL as *no link at all* — which
 * is what PRD §12 q541 found sixty-eight rows getting wrong. It lives here
 * because the announcer that fills the template and TASK-082b's route that
 * answers it never import each other, and a second spelling would break
 * exactly one of them.
 */
export function businessPostPath(slug: string, postId: string): string {
  return `/biz/${encodeURIComponent(slug)}/posts/${encodeURIComponent(postId)}`;
}

/**
 * The same path as a Handlebars template, for the seeded `deep_link_tpl`.
 *
 * Written beside {@link businessPostPath} and asserted equal to it in
 * `seed-and-dto.test.ts`, because a deep link is a **path with the ids in it**
 * — `DeepLinkTemplateSchema` reads `{{postPath}}`, a variable holding a whole
 * URL, as *no link at all*, which is what put sixty-eight seeded rows in that
 * state (PRD §12 q541). The template and the function are the contract between
 * the seeded copy, `apps/web`'s route and (at TASK-094) the phone's deep link,
 * three things that never import each other.
 */
export const BUSINESS_POST_DEEP_LINK_TEMPLATE = '/biz/{{businessSlug}}/posts/{{postId}}';

/**
 * A post as a stranger reads it (`GET /businesses/:idOrSlug/posts`).
 *
 * `.strict()`, and therefore the shape three surfaces agree about: the listing
 * page, the dashboard that wrote it and (at TASK-094) the phone. It carries no
 * review state, no schedule and no reach — a visitor has no business knowing
 * that a moderator looked at this, or how many inboxes it reached.
 *
 * `title` has no `min(1)` floor that a tombstone would fail: a removed post
 * keeps its title and loses its body and photos, so nothing here has to be
 * relaxed for one.
 */
export const PublicBusinessPostSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    kind: BusinessPostKindSchema,
    title: z.string().max(120),
    body: z.string().max(5_000).nullable(),
    mediaIds: z.array(IdSchema),
    cta: CustomCtaSchema.nullable(),
    productId: IdSchema.nullable(),
    publishedAt: IsoDateTimeSchema.nullable(),
    expiresAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type PublicBusinessPost = z.infer<typeof PublicBusinessPostSchema>;

/**
 * A post as its author reads it, which is the public shape plus everything the
 * business is entitled to know about its own row.
 *
 * The split is the point, and it is `business-page.views.ts`'s split restated
 * where a client can hold it to: `reviewNote` is a moderator talking to the
 * business, `publishAt` is the instant the author chose (the one every window
 * is measured against), and `promotedCount` is how far the promotion got.
 */
export const OwnerBusinessPostSchema = PublicBusinessPostSchema.extend({
  status: BusinessPostStatusSchema,
  reviewStatus: BusinessPostReviewStatusSchema,
  reviewNote: z.string().max(500).nullable(),
  publishAt: IsoDateTimeSchema.nullable(),
  promoteFollowers: z.boolean(),
  promotedCount: z.int().min(0).nullable(),
  removalReason: z.string().max(500).nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
}).strict();
export type OwnerBusinessPost = z.infer<typeof OwnerBusinessPostSchema>;

/** `{ items, total }` — the public read, the dashboard list and the review queue. */
export const PublicBusinessPostPageSchema = z
  .object({ items: z.array(PublicBusinessPostSchema), total: z.int().min(0) })
  .strict();
export type PublicBusinessPostPage = z.infer<typeof PublicBusinessPostPageSchema>;

export const OwnerBusinessPostPageSchema = z
  .object({ items: z.array(OwnerBusinessPostSchema), total: z.int().min(0) })
  .strict();
export type OwnerBusinessPostPage = z.infer<typeof OwnerBusinessPostPageSchema>;

/*
 * ---------------------------------------------------------------------------
 * 3. Portfolio (feature map §25 row 3)
 * ---------------------------------------------------------------------------
 */

/**
 * What one photo is in an album.
 *
 * `before`/`after` are §25's "before/after"; `photo` is everything else. The
 * pairing rule is in {@link portfolioAlbumViolations}: an album showing a
 * `before` with no `after` is a comparison with one side, which reads as a
 * mistake rather than as a portfolio.
 */
export const PORTFOLIO_ITEM_ROLES = ['photo', 'before', 'after'] as const;
export const PortfolioItemRoleSchema = z.enum(PORTFOLIO_ITEM_ROLES);
export type PortfolioItemRole = z.infer<typeof PortfolioItemRoleSchema>;

/** Draft, live, or taken down by Trust & Safety — the post tombstone again. */
export const PORTFOLIO_ALBUM_STATUSES = ['draft', 'published', 'removed'] as const;
export const PortfolioAlbumStatusSchema = z.enum(PORTFOLIO_ALBUM_STATUSES);
export type PortfolioAlbumStatus = z.infer<typeof PortfolioAlbumStatusSchema>;

/** The only status the public read returns. */
export const PUBLIC_PORTFOLIO_ALBUM_STATUSES: readonly PortfolioAlbumStatus[] = ['published'];

export const PortfolioItemSchema = z
  .object({
    id: IdSchema,
    mediaId: IdSchema,
    role: PortfolioItemRoleSchema,
    caption: z.string().trim().max(280).nullable(),
    position: z.int().min(0),
  })
  .strict();
export type PortfolioItem = z.infer<typeof PortfolioItemSchema>;

/**
 * §25 row 3's album, field for field: "albums, title, description, photos,
 * before/after, cost, timeline, CTA".
 *
 * **Cost is a range in integer minor units.** A portfolio entry says what a job
 * like this cost, and a single number reads as a quote. `MON-2` prices nothing
 * here and no money moves, so this is descriptive copy with a currency attached
 * — but it is still money, so CLAUDE.md's "no float money" applies.
 *
 * **Timeline is days, not dates.** "Took three weeks" survives being read next
 * year; "March to April" does not.
 */
export const PortfolioAlbumSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    status: PortfolioAlbumStatusSchema,
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(5_000).nullable(),
    costMinMinor: MinorUnitsSchema.min(0).nullable(),
    costMaxMinor: MinorUnitsSchema.min(0).nullable(),
    costCurrency: CurrencyCodeSchema.nullable(),
    timelineDays: z.int().min(1).max(3_650).nullable(),
    cta: CustomCtaSchema.nullable(),
    /**
     * `business.portfolio_labels`, which ships empty — so this ships empty too.
     *
     * On the wire since P82a and **missing from this schema until P82b**, which
     * is the P51 failure the surfaces found: a `.strict()` schema nothing
     * parses with drifts away from the row it describes, and the first caller
     * to parse a real album would have been refused `unrecognized_keys`.
     */
    labels: z.array(z.string().trim().min(1).max(60)),
    position: z.int().min(0),
    items: z.array(PortfolioItemSchema),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type PortfolioAlbum = z.infer<typeof PortfolioAlbumSchema>;

/**
 * The rules an album editor explains and may not set (`GET …/portfolio/rules`).
 *
 * Four `config` rows resolved at the listing's region. They live on a read of
 * the **owner** rather than in the console, because a number restated in a
 * surface is wrong the day an administrator changes it — the P54 rule, applied
 * to a vocabulary (`business.portfolio_labels`, which ships empty) and two
 * bounds.
 */
export const PortfolioRulesSchema = z
  .object({
    labels: z.array(z.string().trim().min(1).max(60)),
    maxAlbums: z.int().min(1),
    maxItemsPerAlbum: z.int().min(2),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type PortfolioRules = z.infer<typeof PortfolioRulesSchema>;

/**
 * What an album says a job like it cost, as a range — or `null` when it says
 * nothing. A currency is required whenever either bound is set, so a missing
 * one means no cost; one bound alone is a range of that one figure. The words
 * around it are each surface's own.
 */
export function portfolioCostRange(
  album: Pick<PortfolioAlbum, 'costMinMinor' | 'costMaxMinor' | 'costCurrency'>,
): { readonly lowMinor: number; readonly highMinor: number; readonly currency: string } | null {
  const { costMinMinor, costMaxMinor, costCurrency } = album;
  if (costCurrency === null) return null;
  const low = costMinMinor ?? costMaxMinor;
  const high = costMaxMinor ?? costMinMinor;
  if (low === null || high === null) return null;
  return { lowMinor: low, highMinor: high, currency: costCurrency };
}

/** `GET /businesses/:idOrSlug/portfolio` and its dashboard twin. */
export const PortfolioAlbumListSchema = z.object({ items: z.array(PortfolioAlbumSchema) }).strict();
export type PortfolioAlbumList = z.infer<typeof PortfolioAlbumListSchema>;

/** What a write proposes, before it becomes a row. */
export interface PortfolioAlbumDraft {
  readonly costMinMinor: number | null;
  readonly costMaxMinor: number | null;
  readonly costCurrency: string | null;
  readonly cta: CustomCta | null;
  readonly items: readonly { readonly role: PortfolioItemRole }[];
}

/** Bounds from config, so no number lives here. */
export interface PortfolioBounds {
  /** `business.portfolio_max_items_per_album`. */
  readonly maxItems: number;
}

/**
 * Everything wrong with a proposed album, as structured field errors.
 *
 * Three rules, each of which would otherwise be a page that renders nonsense:
 * a cost needs its currency and a range needs `min <= max`; a `before` needs an
 * `after` and the other way round; and an album needs at least one photo,
 * because §25 calls it an album.
 */
export function portfolioAlbumViolations(
  draft: PortfolioAlbumDraft,
  bounds: PortfolioBounds,
): readonly FieldError[] {
  const errors: FieldError[] = [];

  const hasCost = draft.costMinMinor !== null || draft.costMaxMinor !== null;
  if (hasCost && draft.costCurrency === null) {
    errors.push({
      path: 'costCurrency',
      code: 'cost_currency_required',
      message: 'A cost needs the currency it is in.',
    });
  }
  if (
    draft.costMinMinor !== null &&
    draft.costMaxMinor !== null &&
    draft.costMinMinor > draft.costMaxMinor
  ) {
    errors.push({
      path: 'costMaxMinor',
      code: 'cost_range_inverted',
      message: 'The top of the range cannot be below the bottom.',
    });
  }

  if (draft.items.length === 0) {
    errors.push({
      path: 'items',
      code: 'album_empty',
      message: 'An album needs at least one photo.',
    });
  }
  if (draft.items.length > bounds.maxItems) {
    errors.push({
      path: 'items',
      code: 'album_too_large',
      message: `An album holds at most ${String(bounds.maxItems)} photos.`,
    });
  }

  const befores = draft.items.filter((item) => item.role === 'before').length;
  const afters = draft.items.filter((item) => item.role === 'after').length;
  if (befores !== afters) {
    errors.push({
      path: 'items',
      code: 'before_after_unpaired',
      message: 'Every “before” photo needs an “after”, and the other way round.',
    });
  }

  return [...errors, ...customCtaViolations(draft.cta)];
}

/*
 * ---------------------------------------------------------------------------
 * 4. Sponsors (feature map §25 row 5)
 * ---------------------------------------------------------------------------
 */

/**
 * §25 row 5's three scopes, verbatim: "Sponsors (group / network / global)".
 *
 * **`network` was catalogued before it was reachable** (P82): Pro Networks
 * arrived with `NET-1` (P100a), and P100b opens the scope to a network's
 * admins at `/networks/:networkId/sponsors`. Catalogued first because the
 * alternative was a migration widening a CHECK later, which P75 records as
 * the thing that only breaks on a long-lived database.
 *
 * `global` is the platform's own sponsor and is admin-only: no organizer buys
 * a logo on everybody's page.
 */
export const SPONSOR_SCOPES = ['group', 'network', 'global'] as const;
export const SponsorScopeSchema = z.enum(SPONSOR_SCOPES);
export type SponsorScope = z.infer<typeof SponsorScopeSchema>;

/**
 * Which scopes an organizer may write — a group's organizers and, since P100b,
 * a network's admins. `global` is the Super Admin's.
 */
export const ORGANIZER_SPONSOR_SCOPES: readonly SponsorScope[] = ['group', 'network'];

/**
 * Approval, because §25 gives the Super Admin "Approve, file validation, URL
 * policy, visibility rules".
 *
 * A sponsor ships **`pending`** and shows nobody until an administrator
 * approves it. A logo and a link on a public page, supplied by whoever runs a
 * group, is exactly the surface that needs a second reader before it is live —
 * and unlike a business post (which appears on the author's own page), a
 * sponsor appears on a page other people's members read.
 */
export const SPONSOR_STATUSES = ['pending', 'approved', 'rejected', 'removed'] as const;
export const SponsorStatusSchema = z.enum(SPONSOR_STATUSES);
export type SponsorStatus = z.infer<typeof SponsorStatusSchema>;

/** The only status a viewer ever sees. */
export const PUBLIC_SPONSOR_STATUSES: readonly SponsorStatus[] = ['approved'];

export const SPONSOR_TRANSITIONS: Readonly<Record<SponsorStatus, readonly SponsorStatus[]>> = {
  pending: ['approved', 'rejected', 'removed'],
  // `approved → pending` is why an edit is not a second row: changing the logo
  // or the link puts it back in the queue rather than letting an approved row
  // quietly become a different sponsor.
  approved: ['pending', 'removed'],
  rejected: ['pending', 'removed'],
  removed: [],
};

/** May this sponsor move there? */
export function sponsorTransitionAllowed(from: SponsorStatus, to: SponsorStatus): boolean {
  return SPONSOR_TRANSITIONS[from].includes(to);
}

export const SponsorSchema = z
  .object({
    id: IdSchema,
    scope: SponsorScopeSchema,
    /** `null` for `global` — the platform is not an entity with an id here. */
    scopeId: IdSchema.nullable(),
    name: z.string().trim().min(1).max(120),
    logoMediaId: IdSchema,
    url: z.url().max(2_048).nullable(),
    description: z.string().trim().max(1_000).nullable(),
    position: z.int().min(0),
    status: SponsorStatusSchema,
    /**
     * Why an administrator decided what they decided.
     *
     * On the wire since P82a and missing here until P82b — the same drift
     * {@link PortfolioAlbumSchema}'s `labels` had, found the same way. The
     * organizer's own console renders it beside a `rejected` row, which is the
     * only thing that makes a rejection actionable.
     */
    decisionNote: z.string().trim().max(500).nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Sponsor = z.infer<typeof SponsorSchema>;

/** `GET /groups/:groupId/sponsors` — the organizer's own list, in its order. */
export const SponsorListSchema = z.object({ items: z.array(SponsorSchema) }).strict();
export type SponsorList = z.infer<typeof SponsorListSchema>;

/** `GET /admin/sponsors` — the approval queue, oldest first. */
export const SponsorPageSchema = z
  .object({ items: z.array(SponsorSchema), total: z.int().min(0) })
  .strict();
export type SponsorPage = z.infer<typeof SponsorPageSchema>;

/**
 * What a visitor sees: a logo, a name and a link.
 *
 * Neither the review state nor the note, because both are a conversation
 * between the organizer and an administrator — a page that showed "rejected"
 * would publish a decision to the very readers it was made to protect.
 */
export const PublicSponsorSchema = SponsorSchema.omit({
  status: true,
  decisionNote: true,
  updatedAt: true,
});
export type PublicSponsor = z.infer<typeof PublicSponsorSchema>;

export const PublicSponsorListSchema = z.object({ items: z.array(PublicSponsorSchema) }).strict();
export type PublicSponsorList = z.infer<typeof PublicSponsorListSchema>;

/**
 * `scopeId` is present exactly when the scope is not `global` — the row's CHECK,
 * restated in code so the write refuses before the database has to.
 */
export function sponsorScopeViolations(
  scope: SponsorScope,
  scopeId: string | null,
): readonly FieldError[] {
  const wantsId = scope !== 'global';
  if (wantsId && scopeId === null) {
    return [
      {
        path: 'scopeId',
        code: 'scope_id_required',
        message: 'A group or network sponsor names the group or network it belongs to.',
      },
    ];
  }
  if (!wantsId && scopeId !== null) {
    return [
      {
        path: 'scopeId',
        code: 'scope_id_forbidden',
        message: 'A platform sponsor belongs to no group.',
      },
    ];
  }
  return [];
}

/*
 * ---------------------------------------------------------------------------
 * 5. Group branding (feature map §25 row 4)
 * ---------------------------------------------------------------------------
 */

/**
 * What `can('branding')` adds to a group page.
 *
 * `name`, `description`, the cover and the social links were already P42's and
 * are **not** gated — a group with no plan still has a name. Only §25's two
 * additions are here, which is why this object is small: the row reads "logo,
 * header, name, description, website & social links" and P42 built four of the
 * six.
 */
export const GroupBrandingSchema = z
  .object({
    logoMediaId: IdSchema.nullable(),
    websiteUrl: z.url().max(2_048).nullable(),
  })
  .strict();
export type GroupBranding = z.infer<typeof GroupBrandingSchema>;

/**
 * What a group's page carries because somebody bought it.
 *
 * {@link PageUpgradesSchema} for a group, and the reason it exists separately
 * is the same reason its resolver does: these are the **organizer's** plan on
 * the group's primary organizer, not a business's.
 *
 * It is on the read for one reason worth stating: an organizer whose plan has
 * lapsed sees no logo, and "we do not sell you that at the moment" has to be
 * distinguishable from "you never uploaded one". Without this pair of booleans
 * a console could only guess, and the guess it would make — absent means never
 * set — is the wrong one exactly when somebody is upset about it.
 */
export const GroupUpgradesSchema = z
  .object({
    /** `can('branding')`: the logo and the website. */
    branding: z.boolean(),
    /** `can('sponsors')`: the sponsor strip. */
    sponsors: z.boolean(),
  })
  .strict();
export type GroupUpgrades = z.infer<typeof GroupUpgradesSchema>;

/*
 * ---------------------------------------------------------------------------
 * The Branded profile, completed (TASK-325 · `PAGE-2`)
 * ---------------------------------------------------------------------------
 */

/**
 * How many videos a listing's slideshow may carry. One: a profile video, among
 * photographs. The ids travel in `slideshowMediaIds` with the pictures, so no
 * wire shape gained a field.
 */
export const BRANDING_SLIDESHOW_MAX_VIDEOS = 1;

/** `GET /businesses/:id/highlights/options` — what the listing may choose from, and holds. */
export const HighlightOptionsSchema = z
  .object({
    /** `business.highlight_keys` where the listing is. Empty until an administrator writes it. */
    options: z.array(z.string()),
    /** What the listing holds now. A key since removed from the vocabulary is still listed. */
    selected: z.array(z.string()),
  })
  .strict();
export type HighlightOptions = z.infer<typeof HighlightOptionsSchema>;

/**
 * `GET /businesses/:id/page/advertising` (TASK-326 · `PAGE-2`) — what the
 * dashboard may tell a listing about advertising on its own public page. A
 * read of its own: the listing projection is parsed strictly by the phone app
 * already on devices, so the answer is never a field of that shape.
 */
export const PageAdvertisingSchema = z
  .object({
    /**
     * Whether the listing holds `page.no_competitor_ads`, by the same question
     * the ad server asks before it serves the `business_page` placement.
     */
    competitorAdsRemoved: z.boolean(),
  })
  .strict();
export type PageAdvertising = z.infer<typeof PageAdvertisingSchema>;

/** A highlight key as words: `family_owned` → "Family owned". The key is the vocabulary. */
export function highlightLabel(key: string): string {
  // `replace`, not `replaceAll`: the phone's runtime reaches this too.
  const words = key.replace(/[_-]+/gu, ' ').trim();
  return words.length === 0 ? key : words.charAt(0).toUpperCase() + words.slice(1);
}
