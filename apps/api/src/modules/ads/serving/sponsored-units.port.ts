/**
 * `SPONSORED_UNITS` — "which sponsored units go on this page, for this
 * viewer?" (P79 · `ADS-1`, `ADS-2`; PDD §13; ADR-087 §6).
 *
 * One decision service every surface asks — the masonry, search and the
 * generic `GET /ads/serve` behind the event-page, group-page and product-feed
 * placements — so the ad-free perk, the flag, the inventory, frequency caps,
 * pacing and the auction are applied by one rule (the P49 "one decision
 * service" pattern).
 *
 * **A port the page's owner injects `@Optional()`, not a registry the ads
 * module fills.** `FeedModule` is neither `@Global()` nor in `api-worker`, so a
 * registry living there could not be reached from this module without
 * importing it; the reverse edge is one optional injection, and a composition
 * root without the ads module (the indexer) simply serves no advertising —
 * which is the correct answer there (ADR-087 §6).
 *
 * The answer is **what to show and how to track it**, never how to draw it:
 * the masonry hydrates a product card and search an index document from the
 * subject id, each labelled `sponsored: true` with the unit's `impressionId`.
 * A unit is already counted as an impression when it is returned, so a caller
 * that drops one (its subject vanished from the index) under-counts, which is
 * in the advertiser's favour.
 */

import type {
  AdCampaignOwner,
  AdCoBrand,
  AdTracking,
  AdCta,
  AdPlacement,
  AdRequestFacts,
  AdSubject,
  AdUpgradePrompt,
  FlagContext,
} from '@jeiger/contracts';

import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';

export const SPONSORED_UNITS = Symbol.for('jeiger:ads:sponsored-units');

export interface SponsoredUnitsRequest {
  readonly placement: AdPlacement;
  /** The most units the page has room for; the inventory's `slots` may allow fewer. */
  readonly maxUnits?: number | undefined;
  readonly viewer: {
    readonly userId?: string | undefined;
    readonly entitlement: EntitlementContext;
    readonly flags: FlagContext;
  };
  /** What the page is about. Every field optional: absent is "cannot answer". */
  readonly facts: Omit<AdRequestFacts, 'placement' | 'interests'>;
  /** For the anonymous viewer key and the network velocity rule. Never stored. */
  readonly client: { readonly ip?: string | undefined; readonly userAgent?: string | undefined };
  /** Subjects already on the page (a sponsored card must not repeat an organic one). */
  readonly excludeSubjectIds?: readonly string[] | undefined;
  /**
   * P101c · the subject the page is about (a listing's products tab names the
   * listing), so an Enhanced Profile can keep other advertisers off it.
   */
  readonly pageSubjectId?: string | undefined;
  /**
   * TASK-322 · the only subjects a unit may promote here. A surface that draws
   * sponsored entries among things it has already judged (the businesses a
   * quote request may go to) names them, so nothing it would not have offered
   * is ever promoted into the list. Absent: any subject the placement accepts.
   */
  readonly onlySubjectIds?: readonly string[] | undefined;
  /**
   * TASK-316 · where the edge says the viewer is, for a surface that has no
   * place of its own to state (the home feed). The server turns it into a
   * place and its ancestors only when a campaign that could serve is aimed at
   * one, and never stores it.
   */
  readonly viewerPoint?: { readonly latitude: number; readonly longitude: number } | undefined;
  readonly now?: Date | undefined;
}

export interface ServedAdUnit {
  readonly impressionId: string;
  readonly placement: AdPlacement;
  readonly campaignId: string;
  /**
   * Who paid for it. P87a: a page that wants a business id asks for
   * `owner.type === 'business'` — an organizer's Event Boost has none, and a
   * surface that assumed one would have drawn somebody else's shop.
   */
  readonly owner: AdCampaignOwner;
  readonly subject: AdSubject;
  readonly headline: string;
  readonly body: string | null;
  readonly cta: AdCta;
  readonly imageMediaId: string | null;
  readonly destination: string;
  /**
   * P101d · the call-tracking number to show instead of the location's own
   * (ADR-144). A surface that draws a call button for the unit dials this.
   */
  readonly trackingPhone?: string | undefined;
  /** P101g · a co-branded creative's partner, drawn beside the brand (ADR-145). */
  readonly coBrand?: AdCoBrand | undefined;
  /**
   * P101g · the listing an organization's unit was drawn as — a Spotlight's
   * product belongs to it, and a card that hydrates a product by its listing
   * needs it (an organization is no listing).
   */
  readonly locationId?: string | undefined;
}

export interface SponsoredUnitsResult {
  readonly units: readonly ServedAdUnit[];
  /** The viewer holds `ads.free`: nothing was served, and a surface may say why. */
  readonly adFree: boolean;
  /**
   * TASK-092g · a "remove ads" prompt minted for this serve, or `null`. Only the
   * `/ads/serve` route draws it; a surface that merely labels sponsored cards
   * (the feed, search) ignores it.
   */
  readonly upgradePrompt: AdUpgradePrompt | null;
}

export interface SponsoredUnitsPort {
  /** Never throws: a failure anywhere serves no advertising, logged. */
  unitsFor(request: SponsoredUnitsRequest): Promise<SponsoredUnitsResult>;
}

/**
 * What a card with its own shape (a search result, a masonry card) carries
 * for a served unit: its click's id, a call-tracking number (P101d), and —
 * for an organization's unit only — the creative it was served with, already
 * filled for the location it was drawn as (P101g · q996). One function, so
 * both surfaces carry exactly the same thing.
 */
export function cardTrackingOf(unit: ServedAdUnit): AdTracking {
  return {
    impressionId: unit.impressionId,
    ...(unit.trackingPhone === undefined ? {} : { trackingPhone: unit.trackingPhone }),
    ...(unit.owner.type === 'organization'
      ? {
          creative: {
            headline: unit.headline,
            body: unit.body,
            cta: unit.cta,
            coBrand: unit.coBrand ?? null,
          },
        }
      : {}),
  };
}

/**
 * `SPONSORED_CLICKS` (TASK-322) — record the click of a served unit on behalf
 * of a surface whose "click" is something that happened on the server: a quote
 * request delivered to a sponsored business. Judged by the same rules as a
 * click a browser reports (`ClickService`), and charged or not by them.
 */
export const SPONSORED_CLICKS = Symbol.for('jeiger:ads:sponsored-clicks');

export interface SponsoredClickOutcome {
  readonly campaignId: string;
  /** What the unit promoted — the caller checks it is what it delivered to. */
  readonly subjectId: string;
  /** Whether the click was valid; an invalid one is counted and never charged. */
  readonly charged: boolean;
  /** Milli-minor units taken from the campaign's budget; 0 for an invalid or unpriced click. */
  readonly costMillis: number;
}

export interface SponsoredClicksPort {
  /** `null` for an impression past its click window: nothing to judge, nothing to bill. */
  record(request: {
    readonly impressionId: string;
    readonly userId?: string | undefined;
    readonly now?: Date | undefined;
  }): Promise<SponsoredClickOutcome | null>;
  /** What an impression promotes, without recording anything; `null` when it has expired. */
  subjectOf(impressionId: string): Promise<string | null>;
}
