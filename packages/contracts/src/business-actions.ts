/**
 * The business detail page's action row — `BIZ-5`, feature map §9.
 *
 * > "Detail page actions: Call, Directions, Website, Message, Request Quote,
 * > Book, Reserve, Join Waitlist, Order, Save, Share, Check-in, **Create Event
 * > here**, **View products**"
 *
 * Fourteen buttons, and the interesting part is not the list — it is that
 * *which ones render* is the same question on `apps/web` and `apps/mobile`,
 * asked of the same listing with the same answer. Feature map §9's Super Admin
 * column says "Enable/eligibility per feature", so a page that hard-coded
 * `business.phone !== null ? <Call/> : null` alongside thirteen other hand-
 * written conditions would be that policy, written twice, drifting apart the
 * first time one of them changed.
 *
 * So the vocabulary and the preconditions live here and
 * {@link resolveBusinessActions} is pure and total. A client renders whatever
 * it returns.
 *
 * ## Four kinds of precondition, and each action has exactly one
 *
 * | Kind | Means | Example |
 * | --- | --- | --- |
 * | `listing` | a column on the listing is non-null, or a fact about it | `phone` → Call |
 * | `attribute` | the listing declares a taxonomy attribute | `reservation` → Reserve |
 * | `flag` | a `FLAG-1` feature flag is on | `qr_checkin` → Check-in |
 * | `feature` | a `can()` decision allows it | — |
 * | `venue` | the listing is a bookable venue **and** a `can()` decision allows it | `event.create.date` → Create Event here |
 * | `always` | nothing gates it | Share |
 *
 * `venue` is one precondition rather than `listing` plus `feature`: "somebody
 * may hold an event *here*" is one question with two halves that are never
 * asked apart, and the listing half is not a column — it is
 * `VenueService.isEligibleVenue`, the capability flag and the category rule
 * together, which the API answers as `venueBookable` (P44). A Create Event here
 * button on a dentist's page would start a flow that ends in "That business is
 * not a bookable venue".
 *
 * One kind each rather than a list, deliberately. An action that needed two
 * would be an action whose availability is a rule, and a rule belongs in
 * `config` or in the `can()` pipeline — not in a table a component reads.
 *
 * ## Order is keyed on the restaurant's ordering links (P98c, PRD §12 q887)
 *
 * Order was the fifth attribute-backed button, keyed on `delivery` — which no
 * administrator had catalogued, so it rendered nowhere, and which would have
 * drawn a button with nothing behind it on a listing that declared delivery
 * and linked no provider. An Order tap *opens a link*: it is the Call button's
 * case, not Reserve's (a reservation is a JEIGER flow; an order is somebody
 * else's checkout). So it is a `listing` precondition, `ordering` — the
 * listing has at least one option `GET /restaurants/:id/ordering` offers —
 * and, like Call, it needs no account: the tap records a surface and never a
 * person. The `delivery` attribute stays what §5 made it, a search filter.
 *
 * ## The four attribute-backed buttons follow the listing's answer
 *
 * Since TASK-291 (PRD §12 q1499) the four keys below are seeded as boolean
 * attributes from Yelp's lists — `raq` ("Request a quote"), `appointments`
 * ("Online appointments"), `reservations` ("Takes reservations") and
 * `waitlist` — scoped to the categories Yelp asks them of. A button renders
 * once the listing answers **yes**; an unanswered or "no" attribute draws
 * nothing, because a button that opened a flow the business does not run
 * would be worse than its absence.
 *
 * The attribute **keys** below are taken from feature map §5, which enumerates
 * the business filters by name ("open now, price, rating, distance,
 * reservation, waitlist, RAQ, delivery, takeout, accessibility…"). No document
 * fixes them as `TaxonomyKey`s, so they are recorded in PRD §12: an
 * administrator who catalogues an attribute under a different key gets no
 * button, and the fix is a key rename rather than a code change.
 *
 * ## What is deliberately *not* here
 *
 * No copy, no icon, no href. A label is translated (`messages/*.json`), an icon
 * is a design-system name, and the target differs per surface — `tel:` on a
 * phone, a maps deep link on iOS, a route on the web. This module answers
 * "may this button exist", and nothing else.
 */

import type { FeatureKey } from './feature-keys.js';
import type { FlagKey } from './flag-keys.js';
import type { GateOutcome } from './entitlement-client.js';

/*
 * ---------------------------------------------------------------------------
 * The vocabulary
 * ---------------------------------------------------------------------------
 */

/** `BIZ-5`'s fourteen, in the order the requirement lists them. */
export const BUSINESS_ACTIONS = [
  'call',
  'directions',
  'website',
  'message',
  'request_quote',
  'book',
  'reserve',
  'join_waitlist',
  'order',
  'save',
  'share',
  'check_in',
  'create_event',
  'view_products',
] as const;

export type BusinessAction = (typeof BUSINESS_ACTIONS)[number];

/** Which listing columns an action can depend on. */
export const BUSINESS_ACTION_LISTING_FIELDS = [
  'phone',
  'website',
  'location',
  'venue',
  // P98c: at least one ordering option is offered (`GET /restaurants/:id/ordering`).
  'ordering',
] as const;
export type BusinessActionListingField = (typeof BUSINESS_ACTION_LISTING_FIELDS)[number];

/**
 * The precondition for one action.
 *
 * A discriminated union rather than four optional fields, so "this action has
 * exactly one precondition" is a type rather than a convention somebody has to
 * keep.
 */
export type BusinessActionRequirement =
  | { readonly kind: 'always' }
  | { readonly kind: 'listing'; readonly field: BusinessActionListingField }
  | { readonly kind: 'attribute'; readonly attributeKey: string }
  | { readonly kind: 'flag'; readonly flag: FlagKey }
  | { readonly kind: 'feature'; readonly anyOf: readonly FeatureKey[] }
  | { readonly kind: 'venue'; readonly anyOf: readonly FeatureKey[] };

export interface BusinessActionDefinition {
  readonly action: BusinessAction;
  readonly requires: BusinessActionRequirement;
  /** True when the action needs a signed-in account to do anything at all. */
  readonly needsAccount: boolean;
}

/**
 * Every action, with the one thing it depends on.
 *
 * Total over {@link BUSINESS_ACTIONS} — `satisfies` makes a missing entry a
 * compile error, which is the property that keeps this honest when `BIZ-5`
 * gains a fifteenth button.
 */
export const BUSINESS_ACTION_DEFINITIONS = {
  // Feature map §7 puts phone, website and address on the listing, so these
  // three are the listing answering for itself. A Call button with no number
  // behind it is the clearest possible example of a control that lies.
  call: { action: 'call', requires: { kind: 'listing', field: 'phone' }, needsAccount: false },
  directions: {
    action: 'directions',
    requires: { kind: 'listing', field: 'location' },
    needsAccount: false,
  },
  website: {
    action: 'website',
    requires: { kind: 'listing', field: 'website' },
    needsAccount: false,
  },

  // `INB-1`: a `user_business` conversation. Nothing gates *starting* one — the
  // API's own anti-spam heuristic and throttle decide whether it lands — but it
  // is a message from an account, so there has to be one.
  message: { action: 'message', requires: { kind: 'always' }, needsAccount: true },

  // The four the taxonomy answers for. See the header.
  request_quote: {
    action: 'request_quote',
    requires: { kind: 'attribute', attributeKey: 'raq' },
    needsAccount: true,
  },
  book: {
    action: 'book',
    requires: { kind: 'attribute', attributeKey: 'appointments' },
    needsAccount: true,
  },
  reserve: {
    action: 'reserve',
    requires: { kind: 'attribute', attributeKey: 'reservations' },
    needsAccount: true,
  },
  join_waitlist: {
    action: 'join_waitlist',
    requires: { kind: 'attribute', attributeKey: 'waitlist' },
    needsAccount: true,
  },

  // P98c (q887): the listing's ordering links, not the `delivery` attribute —
  // an Order tap opens a provider's page, so a button with no link behind it
  // would be Call with no number. No account: the tap records a surface, never
  // a person, and a guest orders from the restaurant's provider signed in or not.
  order: { action: 'order', requires: { kind: 'listing', field: 'ordering' }, needsAccount: false },

  // `COL-1`: every account has a "Want to go" collection from registration, so
  // Save needs nothing but an account.
  save: { action: 'save', requires: { kind: 'always' }, needsAccount: true },
  // The one thing a logged-out visitor can always do, and the reason a listing
  // page is public at all.
  share: { action: 'share', requires: { kind: 'always' }, needsAccount: false },

  // `qr_checkin` is the flag feature map §14 and `FLAG-1` both name. The
  // capability arrives with P48; the flag is what keeps the button off until it
  // does, without this table needing to know which prompt built it.
  check_in: {
    action: 'check_in',
    requires: { kind: 'flag', flag: 'qr_checkin' },
    needsAccount: true,
  },

  // `BIZ-5`'s "Create Event here" — the venue-preselected draft. Either kind of
  // event qualifies, which is why this is `anyOf` rather than one key: a user
  // entitled to Meetup Events but not Date Events still gets the button, and
  // the form offers only what they may create.
  create_event: {
    action: 'create_event',
    requires: { kind: 'venue', anyOf: ['event.create.meetup', 'event.create.date'] },
    needsAccount: true,
  },

  // `BIZ-3`'s catalogue. Ungated and public — it is a link to a tab of the same
  // page, and a directory that hid its products from visitors would be a shop
  // with the blinds down.
  view_products: { action: 'view_products', requires: { kind: 'always' }, needsAccount: false },
} as const satisfies Record<BusinessAction, BusinessActionDefinition>;

/*
 * ---------------------------------------------------------------------------
 * Resolution
 * ---------------------------------------------------------------------------
 */

/** What a caller knows about the listing and the viewer. */
export interface BusinessActionContext {
  /** Non-null listing columns. A caller passes what the listing actually has. */
  readonly listing: Readonly<Partial<Record<BusinessActionListingField, boolean>>>;
  /** Taxonomy attribute keys this listing declares with a truthy value. */
  readonly attributeKeys: readonly string[];
  /** Resolved flags. A flag absent from the map is **off** — `FLAG-1`'s rule. */
  readonly flags: Readonly<Record<string, boolean>>;
  /** `can()` outcomes for the feature keys this table names. Absent is `hide`. */
  readonly features: Readonly<Partial<Record<FeatureKey, GateOutcome>>>;
  /** Whether anybody is signed in. */
  readonly signedIn: boolean;
}

/**
 * What one action resolves to.
 *
 * The same three-way split `gateOutcome` makes, and for the same reason: a
 * `plan` denial is something the viewer can act on and gets a prompt; a flag,
 * a missing phone number or an uncatalogued attribute is not, and the control
 * disappears rather than sitting there disabled.
 *
 * `signin` is the fourth, and it is not a denial: the action exists, the
 * viewer simply has no account yet. A page sends them to `/login?next=` rather
 * than hiding a button whose only problem is that nobody is signed in.
 */
export type BusinessActionOutcome = 'allow' | 'upgrade' | 'signin' | 'hide';

/**
 * Which of `BIZ-5`'s buttons this page draws.
 *
 * Pure, total and dependency-free, so it is a unit test over an object rather
 * than a fixture in a browser. Order follows {@link BUSINESS_ACTIONS}, which is
 * `BIZ-5`'s own order — a page that wants a different one reorders what it gets
 * back rather than relying on this.
 */
export function resolveBusinessActions(
  context: BusinessActionContext,
): Readonly<Record<BusinessAction, BusinessActionOutcome>> {
  const resolved = {} as Record<BusinessAction, BusinessActionOutcome>;
  // Built once rather than per action: fourteen linear scans of the same list is
  // the difference between a lookup and a search, on a function every listing
  // page calls.
  const declared = new Set(context.attributeKeys);

  for (const action of BUSINESS_ACTIONS) {
    resolved[action] = resolveOne(BUSINESS_ACTION_DEFINITIONS[action], context, declared);
  }

  return resolved;
}

/**
 * Which taxonomy attributes a listing actually declares — the
 * `attributeKeys` {@link resolveBusinessActions} is given.
 *
 * "Declares" means a truthy value, not merely a row: an attribute explicitly
 * set to `false` — "no, we do not take reservations" — must not produce a
 * Reserve button. A `0` is likewise not a declaration, while any non-empty
 * string or list is.
 *
 * Moved from `apps/web` at P94e, when the phone's listing started drawing
 * Reserve and Join Waitlist: "is `false` a declaration?" is exactly the kind of
 * question a second copy answers differently (the P56 rule).
 */
export function declaredAttributeKeys(
  listing: {
    readonly attributes: readonly { readonly attributeId: string; readonly value: unknown }[];
  },
  keysById: ReadonlyMap<string, string>,
): readonly string[] {
  const keys: string[] = [];

  for (const attribute of listing.attributes) {
    const key = keysById.get(attribute.attributeId);
    if (key !== undefined && isDeclaredAttributeValue(attribute.value)) keys.push(key);
  }

  return keys;
}

function isDeclaredAttributeValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** The subset that renders, in `BIZ-5` order. The shape a component wants. */
export function visibleBusinessActions(
  outcomes: Readonly<Record<BusinessAction, BusinessActionOutcome>>,
): readonly BusinessAction[] {
  return BUSINESS_ACTIONS.filter((action) => outcomes[action] !== 'hide');
}

function resolveOne(
  definition: BusinessActionDefinition,
  context: BusinessActionContext,
  declared: ReadonlySet<string>,
): BusinessActionOutcome {
  const { requires, needsAccount } = definition;

  /*
   * The precondition is checked **before** the account, deliberately. A listing
   * with no phone number has no Call button for anybody, and prompting a
   * signed-out visitor to sign in for a capability that does not exist on this
   * listing would be a sign-in wall in front of nothing.
   */
  switch (requires.kind) {
    case 'always':
      break;
    case 'listing':
      if (context.listing[requires.field] !== true) return 'hide';
      break;
    case 'attribute':
      if (!declared.has(requires.attributeKey)) return 'hide';
      break;
    case 'flag':
      // Absent is off — every failure resolves a flag off, `modules/flags`' rule.
      if (context.flags[requires.flag] !== true) return 'hide';
      break;
    case 'venue':
    case 'feature': {
      // `venue` is `feature` on a listing that is a bookable venue. See the header.
      if (requires.kind === 'venue' && context.listing.venue !== true) return 'hide';
      /*
       * `anyOf`, resolved to the *best* outcome across the keys: a viewer who
       * may create a Meetup Event but not a Date Event sees the button, and a
       * viewer whose only refusal is their plan sees the upgrade prompt.
       * Nothing here branches on a plan name — these are `can()` outcomes.
       */
      const outcomes = new Set(requires.anyOf.map((key) => context.features[key] ?? 'hide'));
      if (outcomes.has('allow')) break;
      if (outcomes.has('upgrade')) return context.signedIn ? 'upgrade' : 'signin';
      return 'hide';
    }
  }

  if (needsAccount && !context.signedIn) return 'signin';
  return 'allow';
}
