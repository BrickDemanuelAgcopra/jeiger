/**
 * The feature-key catalogue — every gated capability in JEIGER, in one place.
 *
 * `PLAN-2` requires a **data-driven** entitlement matrix: plans map to feature
 * keys as rows in `entitlements`, never as `if (plan === 'premium')` branches
 * (CLAUDE.md, absolute prohibitions). This file is the closed set those rows
 * are keyed by, and the argument accepted by `@Requires(key)` (PDD §6) and by
 * the client `can()` SDK.
 *
 * Sources: PDD §6 (the eight namespaced examples) and feature map §29 (the
 * entitlement matrix, which enumerates the rest). Adding a capability means
 * adding it here first — the API guard, the admin plan builder and the client
 * gate all derive from `FEATURE_KEYS`.
 */

import { z } from 'zod';

/**
 * Every gated capability. Order is grouped by surface for readability only;
 * nothing depends on it.
 *
 * `as const` makes this a literal tuple, so `FeatureKey` is a closed union and
 * `FEATURE_KEY_META` below is exhaustive-checked by the compiler.
 */
export const FEATURE_KEYS = [
  // Events, cost-share and the RPS game (PDD §6, §8, §9; feature map §11–13)
  'event.create.meetup',
  'event.create.date',
  // P43 · `EVT-1`. The kinds feature map §11 lists that are not a format, a
  // price or a recurrence (ADR-051); `EVENT_TYPE_RULES` maps each onto its key.
  'event.create.standard',
  'event.create.network',
  'event.create.fundraising',
  'event.create.template',
  'event.create.community',
  'event.create.elite_only',
  // TASK-177 · `EVT-18`: Design with Canva; behind `canva`.
  'canva.design',
  // TASK-171 · `EVT-14`: inviting, removing and handing over to co-hosts; behind `meetup_cohosts`.
  'event.cohosts',
  // TASK-174 · `NOT-3`, `NOT-4`: inviting guests by email, and Meetup blasts.
  'event.guest_import',
  'event.blast',
  // TASK-176 · `EVT-17`: making and sharing greeting cards; behind `greeting_cards`.
  'greeting_card.create',
  // TASK-172 · `EVT-15`: a custom poster or hue (a template is free); behind `invitation_style`.
  'event.invitation_style.custom',
  'rps.challenge',
  // P102a · `RPS-8`: buy, gift and equip cosmetics; behind `virtual_goods`.
  'rps.cosmetics',
  'gift.send',
  'venue.book',
  'masonry.featured.buy',

  // Dating (feature map §15, §29)
  'dating.likes.unlimited',
  'dating.superswipe',
  'dating.spotlight',
  'dating.note',
  // TASK-210 · `PAY-2`: buying a consumables pack; behind `consumables` (PRD §12 q1337).
  'wallet.purchase',
  'dating.backtrack',
  'dating.extend',
  'dating.rematch',
  'dating.liked_you.full',
  'dating.incognito',
  'filters.advanced',
  // P65. Feature map §15 lists the ethnicity filter beside, not inside, the
  // advanced tier, and gives it its own region ("US/CA"). Its own key is what
  // lets the matrix price it and `eligibility_rules` confine it. ADR-073.
  'filters.ethnicity',
  'geo.travel_mode',
  'photo.insights',
  'fast_track',

  // Consumer perks (feature map §29)
  'ads.free',
  'badges',
  'app_icons',
  'support.priority',
  // TASK-092g · feature map §39 "Premium value drivers … early access": a tier
  // that includes it is admitted to a flag targeted `earlyAccess: true`.
  'early_access',
  'first_announcements',
  'dm.unlimited',
  'waitlist.priority',
  'attendee_list.full',
  'fee.exempt',

  // Groups, events and organiser capabilities (feature map §10, §11, §14, §29)
  'groups.max',
  'events.per_month',
  'attendees.max',
  'event.online',
  'event.hybrid',
  'event.recurring',
  'event.ticketing',
  'group.dues',
  'event.ai_generate',
  'registration.forms',
  'network.create',
  // TASK-244b · `TRN-1`: tournaments for premium organizers (PDD §8.14, ADR-182, q1355);
  // behind `tournaments`. No plan grants them until the plan builder does.
  'tournament.create',
  'tournament.paid_entry',
  'tournament.max_entrants',
  'tournament.divisions_max',
  'tournaments.per_month',

  // Business / organiser dashboard capabilities (feature map §21–27, §29)
  'analytics.pro',
  'api.access',
  'branding',
  'sponsors',
  'raq',
  'reservations',
  'portfolio',
  'licenses',
  'receptionist',
  // TASK-334 · `AIP-1`: minutes the receptionist spends on calls in a period. A plan with no cell
  // for it does not meter; the receptionist itself is still the boolean above.
  'receptionist.minutes',
  'kiosk',
  'guest_manager',
  'highlights',
  // TASK-326 · `PAGE-2`: the Enhanced profile — no other business's advertising on this
  // listing's own page. Sold to one listing (TASK-324); no plan grants it until the builder does.
  'page.no_competitor_ads',
  'ads.campaigns',
  'ai.assistant',
  'menu_vision',
  // P101a · `ADS-3`: §27 row 1, sold by the Enterprise plan (`PLAN-1`).
  'enterprise.organizations',
  'enterprise.bulk',
  // P101b · `ADS-3`: §27 row 1's "lead routing" and "data feeds", the same plan.
  'enterprise.routing',
  'enterprise.feeds',
  // P101c · `ADS-3`: §26 row 4's enterprise ads, the same plan (ADR-143).
  'enterprise.ads',
] as const;

export const FeatureKeySchema = z.enum(FEATURE_KEYS);
export type FeatureKey = z.infer<typeof FeatureKeySchema>;

/**
 * How a plan grants the key, which determines the shape of the `entitlements`
 * row's `value_json` and how the PDD §6 pipeline treats it:
 *
 * - `boolean` — granted or not; the quota step is a no-op.
 * - `limit`   — a standing ceiling that is *checked*, not consumed
 *               (`groups_max`, `attendees_max`): resolving to `5` means "at
 *               most 5 exist at once".
 * - `quota`   — a periodic allowance that is *consumed* and reset by the
 *               scheduler (`SuperSwipes/wk`, `events_per_month`).
 *
 * Feature map §29 states the matrix in exactly these three forms; keeping the
 * distinction as data is what lets one resolver serve all of them.
 */
export type FeatureKind = 'boolean' | 'limit' | 'quota';

/**
 * Which surface's plans can grant the key (feature map §29 splits the builder by
 * audience).
 *
 * A tuple rather than a bare union because it is also the "user type" a feature
 * flag targets (`FLAG_USER_TYPES` in `./flags.ts`): a flag aimed at business
 * users and a plan sold to business users have to mean the same thing, and two
 * hand-written lists would eventually disagree.
 */
export const FEATURE_AUDIENCES = ['consumer', 'business', 'organizer'] as const;
export type FeatureAudience = (typeof FEATURE_AUDIENCES)[number];

export interface FeatureKeyMeta {
  readonly kind: FeatureKind;
  readonly audience: readonly FeatureAudience[];
}

/**
 * Metadata for every key. Typed as a total record over `FeatureKey`, so
 * omitting a key here is a compile error rather than a runtime surprise in the
 * plan builder.
 */
export const FEATURE_KEY_META: Readonly<Record<FeatureKey, FeatureKeyMeta>> = {
  'event.create.meetup': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.create.date': { kind: 'boolean', audience: ['consumer'] },
  /*
   * P43. The same audience `event.create.meetup` has wherever a consumer can
   * reasonably run one (an ordinary event, a network event, a fundraiser, one
   * made from a template), and organizer-only for the two §11 calls official.
   * An organizer audience alone is not what keeps a community event official:
   * `EventService` also requires `permission.community.manage`, because
   * `rbac.ts` forbids role-gating a key a non-business plan can carry.
   */
  'event.create.standard': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.create.network': { kind: 'boolean', audience: ['organizer'] },
  'event.create.fundraising': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.create.template': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.create.community': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.create.elite_only': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'canva.design': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.cohosts': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.guest_import': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.blast': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'greeting_card.create': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'event.invitation_style.custom': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'rps.challenge': { kind: 'boolean', audience: ['consumer'] },
  'rps.cosmetics': { kind: 'boolean', audience: ['consumer'] },
  'gift.send': { kind: 'boolean', audience: ['consumer'] },
  /*
   * All three audiences, and `business` is the one that was missing.
   *
   * `@Requires('venue.book')` gates `PUT /businesses/:businessId/venue` — a
   * BUSINESS marking its own listing available as a venue (`BIZ-4`, feature map
   * §7). `EntitlementMatrixService` resolves a principal's plans by their
   * `userType`, and a business plan can only carry business-audience keys, so
   * with `business` absent **no business account could ever be granted this and
   * the route was unreachable by construction** — `can()` denied with reason
   * `plan`, for ever, whatever an administrator put in the matrix.
   *
   * Live since P33 wired the route and invisible until P41b ran the business
   * Playwright suite against a deployed staging: the dashboard showed "You do
   * not have access to this capability" and nothing else said why.
   *
   * `consumer` and `organizer` stay: P44's venue *booking* is the other side of
   * the same capability, requested by the person holding the event.
   */
  'venue.book': { kind: 'boolean', audience: ['consumer', 'organizer', 'business'] },
  /*
   * A `limit`, not a `boolean`, and the distinction is the whole feature.
   *
   * Feature map §6 sells a business "Featured placement" and §7 files the
   * product catalogue under "Product moderation, **limits**"; §29 requires the
   * matrix that expresses both to be data. A boolean can only say "this plan
   * may feature products", which in practice means *unlimited* featured
   * products for anybody on any paid plan — and `masonry_featured_ratio` then
   * decides whose show, at random, with no ladder to sell. A `limit` says "at
   * most N featured at once", which is what a plan tier actually differs by.
   *
   * Checked, never consumed: `setFeatured` counts the business's current
   * featured rows against the resolved limit, the `groups.max`/`attendees.max`
   * shape. ADR-027.
   */
  'masonry.featured.buy': { kind: 'limit', audience: ['business'] },

  'dating.likes.unlimited': { kind: 'boolean', audience: ['consumer'] },
  'dating.superswipe': { kind: 'quota', audience: ['consumer'] },
  'dating.spotlight': { kind: 'quota', audience: ['consumer'] },
  'dating.note': { kind: 'quota', audience: ['consumer'] },
  'wallet.purchase': { kind: 'boolean', audience: ['consumer'] },
  'dating.backtrack': { kind: 'boolean', audience: ['consumer'] },
  'dating.extend': { kind: 'quota', audience: ['consumer'] },
  'dating.rematch': { kind: 'quota', audience: ['consumer'] },
  'dating.liked_you.full': { kind: 'boolean', audience: ['consumer'] },
  'dating.incognito': { kind: 'boolean', audience: ['consumer'] },
  'filters.advanced': { kind: 'boolean', audience: ['consumer'] },
  'filters.ethnicity': { kind: 'boolean', audience: ['consumer'] },
  'geo.travel_mode': { kind: 'boolean', audience: ['consumer'] },
  'photo.insights': { kind: 'boolean', audience: ['consumer'] },
  fast_track: { kind: 'boolean', audience: ['consumer'] },

  'ads.free': { kind: 'boolean', audience: ['consumer', 'business'] },
  badges: { kind: 'boolean', audience: ['consumer'] },
  app_icons: { kind: 'boolean', audience: ['consumer'] },
  'support.priority': { kind: 'boolean', audience: ['consumer', 'business', 'organizer'] },
  early_access: { kind: 'boolean', audience: ['consumer', 'business', 'organizer'] },
  first_announcements: { kind: 'boolean', audience: ['consumer'] },
  'dm.unlimited': { kind: 'boolean', audience: ['consumer'] },
  'waitlist.priority': { kind: 'boolean', audience: ['consumer'] },
  'attendee_list.full': { kind: 'boolean', audience: ['consumer', 'organizer'] },
  'fee.exempt': { kind: 'boolean', audience: ['consumer', 'organizer'] },

  /*
   * Consumers too (PRD §12 q1233, TASK-129). Every account registers as a
   * `consumer`, and with this key on the organizer audience alone nobody on
   * prod could create a group: the organizer tiers are unpriced and prod takes
   * no payments. The owner's Option C sells a small allowance on consumer Free
   * now (`{"limit":1}`) and keeps the organizer tiers for more. The audience is
   * what puts the column on a plan's Entitlements matrix; the resolver never
   * asked it.
   */
  'groups.max': { kind: 'limit', audience: ['consumer', 'organizer'] },
  'events.per_month': { kind: 'quota', audience: ['consumer', 'organizer'] },
  'attendees.max': { kind: 'limit', audience: ['organizer'] },
  'event.online': { kind: 'boolean', audience: ['organizer'] },
  'event.hybrid': { kind: 'boolean', audience: ['organizer'] },
  'event.recurring': { kind: 'boolean', audience: ['organizer'] },
  'event.ticketing': { kind: 'boolean', audience: ['organizer'] },
  'group.dues': { kind: 'boolean', audience: ['organizer'] },
  /*
   * P84e. `consumer` was missing, and it is `venue.book`'s bug above, second
   * sighting — a route unreachable by construction rather than by a decision
   * anybody made.
   *
   * §33's row says the Consumer column **uses** AI event generation, §11 lists
   * "AI generation" among what a consumer creates with, and `apps/web`'s event
   * form has drawn the description button behind `can('event.ai_generate')`
   * since P52. But `EntitlementMatrixService` resolves a principal's plans by
   * their `userType`, an organizer plan can only carry organizer-audience
   * keys — and `PLAN_CATALOGUE` seeds **no organizer default plan** at all. So
   * with `organizer` alone, every account that creates an event on the
   * consumer site (`event.create.date` is consumer-only; `event.create.meetup`
   * is both) was denied at `can()`'s `plan` step, for ever, whatever an
   * administrator put in the matrix.
   *
   * Live since P84a wired the route and invisible until this task drove it in
   * a browser: the form simply drew no button, which is what it is supposed to
   * do when the capability is denied. `POST /events/:id/ai-plan` reuses the
   * same key (PRD §12 q543's reasoning) and was unreachable with it.
   */
  'event.ai_generate': { kind: 'quota', audience: ['consumer', 'organizer'] },
  'registration.forms': { kind: 'boolean', audience: ['organizer'] },
  'network.create': { kind: 'boolean', audience: ['business', 'organizer'] },
  /*
   * TASK-244b · `TRN-1` (PRD §12 q1355, q1358). Organizer-only: a tournament is
   * an organizer's paid capability, and organizers have no free tier (q35), so
   * an account without an organizer plan carrying these is refused at `plan`.
   * `tournament.max_entrants` bounds one division's capacity and
   * `tournament.divisions_max` one tournament's divisions — standing limits,
   * checked, never consumed; `tournaments.per_month` is spent at publish.
   */
  'tournament.create': { kind: 'boolean', audience: ['organizer'] },
  'tournament.paid_entry': { kind: 'boolean', audience: ['organizer'] },
  'tournament.max_entrants': { kind: 'limit', audience: ['organizer'] },
  'tournament.divisions_max': { kind: 'limit', audience: ['organizer'] },
  'tournaments.per_month': { kind: 'quota', audience: ['organizer'] },

  'analytics.pro': { kind: 'boolean', audience: ['business', 'organizer'] },
  /*
   * P100h · `organizer` added: a Pro Network's API applications are sold on its
   * **founder's** organizer plan, the q917 arrangement for its sponsors — a
   * network has no listing, and its founder no `business` audience (PRD §12
   * q922, q543). A business's applications still ask the listing owner's
   * `business` plan; nothing else changes for them.
   */
  'api.access': { kind: 'quota', audience: ['business', 'organizer'] },
  branding: { kind: 'boolean', audience: ['business', 'organizer'] },
  sponsors: { kind: 'boolean', audience: ['organizer'] },
  raq: { kind: 'boolean', audience: ['business'] },
  reservations: { kind: 'boolean', audience: ['business'] },
  portfolio: { kind: 'boolean', audience: ['business'] },
  licenses: { kind: 'boolean', audience: ['business'] },
  receptionist: { kind: 'boolean', audience: ['business'] },
  'receptionist.minutes': { kind: 'quota', audience: ['business'] },
  kiosk: { kind: 'boolean', audience: ['business'] },
  guest_manager: { kind: 'boolean', audience: ['business'] },
  highlights: { kind: 'boolean', audience: ['business'] },
  'page.no_competitor_ads': { kind: 'boolean', audience: ['business'] },
  'ads.campaigns': { kind: 'boolean', audience: ['business'] },
  'ai.assistant': { kind: 'boolean', audience: ['business', 'organizer'] },
  menu_vision: { kind: 'boolean', audience: ['business'] },
  /*
   * P101a · `ADS-3`: founding an organization (a brand account over several
   * listings) and running a bulk update across its locations — feature map §27
   * row 1, the Enterprise plan's "multi-location brands, bulk tools". Both are
   * `business`: the founder is a listing owner (ADR-141).
   */
  'enterprise.organizations': { kind: 'boolean', audience: ['business'] },
  'enterprise.bulk': { kind: 'boolean', audience: ['business'] },
  /*
   * P101b · `ADS-3`: routing an organization's leads to the people who handle
   * them, and outbound data feeds of its locations (ADR-142). Asked of the
   * organization's founder at the act (the q868 arrangement), because the
   * routing itself runs with nobody signed in.
   */
  'enterprise.routing': { kind: 'boolean', audience: ['business'] },
  'enterprise.feeds': { kind: 'boolean', audience: ['business'] },
  /*
   * P101c · `ADS-3`: advertising as an organization under an enterprise
   * contract — accepting one and building its Showcase and Spotlight
   * campaigns (ADR-143). Asked of the person at the act; serving asks it of
   * the founder, the q971 arrangement, because nobody is signed in then.
   */
  'enterprise.ads': { kind: 'boolean', audience: ['business'] },
};

/** Narrow an arbitrary string to a `FeatureKey` without throwing. */
export function isFeatureKey(value: string): value is FeatureKey {
  return Object.hasOwn(FEATURE_KEY_META, value);
}

/** Every key a given plan audience is allowed to grant. */
export function featureKeysFor(audience: FeatureAudience): FeatureKey[] {
  return FEATURE_KEYS.filter((key) => FEATURE_KEY_META[key].audience.includes(audience));
}
