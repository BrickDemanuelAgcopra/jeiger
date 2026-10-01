/**
 * One search hit → one `BIZ-6` result card.
 *
 * "Result cards with rating, review count, price, categories, distance,
 * open/closed, sponsored label, badges, highlights, media." Every one of those
 * is answered from the indexed document and the caller's own point — **no
 * second read of any store**, which is the property that makes an infinite
 * scroll of twenty cards one request rather than twenty-one.
 *
 * ## Open/closed is computed here, not stored
 *
 * The document carries the concrete UTC intervals its schedule expands to
 * (`openWindows`) plus the two closure shapes. Which of the four `OPEN_STATES`
 * a card shows is then a question about *now*, answered at read time from those
 * ranges — so two callers a minute apart get two correct answers from one
 * document, and a business that closes at six does not need reindexing at six.
 *
 * The precedence is the hours engine's own, and deliberately the same order:
 * a permanent closure beats a temporary one, which beats the windows. It has to
 * be, because `openingWindows` already drops a closed date — so a closure is
 * visible here only as the *absence* of a window, and without the closure
 * ranges beside them the card could not tell "closed today" from "closed for
 * good".
 *
 * ## Distance is computed, not sorted for
 *
 * `_geo_distance` gives a distance only when it is the sort, and `BIZ-6` puts
 * distance on every card. So it is `haversineMetres` over the document's own
 * point — the same function the duplicate detector uses, so two parts of JEIGER
 * cannot disagree about how far apart two things are.
 */

import {
  EVENT_FORMATS,
  haversineMetres,
  PRICE_LEVELS,
  type EventFormat,
  type OpenStateName,
  type PriceLevel,
  type SearchEntityType,
  type SearchOpenState,
  type SearchResultCard,
} from '@jeiger/contracts';

import type { DateRangeValue } from '../index/search-document.types.js';
import type { SearchHit } from '../index/search-index.service.js';
import type { GeoPoint } from './query-builder.js';

const METRES_PER_KM = 1000;

/** What the presenter needs beyond the hit. */
export interface CardContext {
  /** Where the caller searched from, for `distanceKm`. Null when they gave no point. */
  readonly point: GeoPoint | null;
  /** `SRCH-5`: true for a pinned editorial slot and for an auction result (P79). */
  readonly sponsored: boolean;
  /** P79: an auction result's click tracking. */
  readonly ad?:
    { readonly impressionId: string; readonly trackingPhone?: string | undefined } | undefined;
  readonly now: Date;
}

export function toResultCard(hit: SearchHit, context: CardContext): SearchResultCard {
  const source = hit.source;
  const entityType = str(source.entityType) as SearchEntityType;
  const location = source.location as { lat?: number; lon?: number } | null | undefined;

  return {
    entityType,
    id: str(source.id) ?? hit.id,
    slug: str(source.slug) ?? '',
    name: str(source.name) ?? '',
    description: str(source.description) ?? null,
    snippet: snippetOf(hit),

    categories: categoriesOf(source),
    tags: strings(source.tags),
    badges: strings(source.badges),
    highlights: strings(source.highlights),

    rating: num(source.rating),
    reviewCount: num(source.reviewCount) ?? 0,

    imageIds: strings(source.imageIds),

    coordinates:
      location?.lat === undefined || location.lon === undefined
        ? null
        : { latitude: location.lat, longitude: location.lon },
    locationId: str(source.locationId) ?? null,
    distanceKm: distanceKmOf(location, context.point),

    sponsored: context.sponsored,
    ...(context.ad === undefined
      ? {}
      : {
          ad: {
            impressionId: context.ad.impressionId,
            ...(context.ad.trackingPhone === undefined
              ? {}
              : { trackingPhone: context.ad.trackingPhone }),
          },
        }),

    ...(entityType === 'business'
      ? {
          business: {
            priceLevel: priceLevelOf(source.priceLevel),
            openState: openStateOf(source, context.now),
            venueCapable: source.venueCapable === true,
            venueCapacity: num(source.venueCapacity),
            claimed: source.claimed === true,
            verified: source.verified === true,
            // Empty here and filled by `decorateWithDigests` after the page is
            // built: a digest is a business-module row a job rewrites on its
            // own schedule, and this function's property is that a hit becomes
            // a card with no second read of any store.
            popularOfferings: [],
          },
        }
      : {}),
    ...(entityType === 'product'
      ? {
          product: {
            businessId: str(source.businessId) ?? '',
            businessName: str(source.businessName) ?? '',
            priceMinor: num(source.priceMinor),
            currency: str(source.currency) ?? '',
            stockStatus: str(source.stockStatus) ?? '',
            featured: source.featured === true,
          },
        }
      : {}),
    ...(entityType === 'event'
      ? {
          event: {
            startsAt: str(source.startsAt) ?? null,
            endsAt: str(source.endsAt) ?? null,
            format: eventFormatOf(source.format),
            groupId: str(source.groupId) ?? null,
          },
        }
      : {}),
    ...(entityType === 'group'
      ? {
          group: {
            memberCount: num(source.memberCount) ?? 0,
            privacy: str(source.privacy) ?? '',
          },
        }
      : {}),
  };
}

/**
 * Which of the four states this listing is in, right now.
 *
 * `null` — rather than `closed` — when the document carries no hours at all,
 * because "we do not know when this place is open" and "this place is shut" are
 * different things and only one of them should be printed on a card.
 */
export function openStateOf(source: Record<string, unknown>, now: Date): SearchOpenState | null {
  const windows = ranges(source.openWindows);
  const closures = ranges(source.temporaryClosures);
  const permanentFrom = str(source.permanentlyClosedFrom);

  if (windows.length === 0 && closures.length === 0 && permanentFrom === null) return null;

  const at = now.getTime();

  if (permanentFrom !== null && Date.parse(permanentFrom) <= at) {
    // No reopening is reported, because reporting one would contradict the
    // decision — the rule `evaluateOpenState` follows.
    return { state: 'closed_permanently', closesAt: null, opensAt: null };
  }

  const open = windows.find((window) => Date.parse(window.gte) <= at && at < Date.parse(window.lt));
  if (open !== undefined) {
    return { state: 'open', closesAt: open.lt, opensAt: null };
  }

  const next = windows
    .filter((window) => Date.parse(window.gte) > at)
    .toSorted((left, right) => Date.parse(left.gte) - Date.parse(right.gte))[0];
  const opensAt = next?.gte ?? null;

  const closed: OpenStateName = closures.some(
    (closure) => Date.parse(closure.gte) <= at && at < Date.parse(closure.lt),
  )
    ? 'closed_temporarily'
    : 'closed';

  return { state: closed, closesAt: null, opensAt };
}

/* ------------------------------------------------------------------ helpers */

/**
 * The document's category triples.
 *
 * Three parallel arrays in the index rather than an array of objects, because a
 * `nested` field is what an array of objects would have to be for its filters
 * to work per element — and every filter here is on the ids alone. They are
 * zipped back into `{ id, slug, label }` for the card, and a ragged set is
 * truncated to the shortest rather than producing an entry with an empty half.
 */
function categoriesOf(source: Record<string, unknown>): SearchResultCard['categories'] {
  const ids = strings(source.categoryIds);
  const slugs = strings(source.categorySlugs);
  const labels = strings(source.categoryLabels);
  const count = Math.min(ids.length, slugs.length, labels.length);

  return Array.from({ length: count }, (_unused, position) => ({
    id: ids[position] as string,
    slug: slugs[position] as string,
    label: labels[position] as string,
  }));
}

/** Highlighted fragments across every highlighted field, capped at the schema's five. */
function snippetOf(hit: SearchHit): string[] {
  return Object.values(hit.highlight).flat().slice(0, 5);
}

function distanceKmOf(
  location: { lat?: number; lon?: number } | null | undefined,
  point: GeoPoint | null,
): number | null {
  if (point === null || location?.lat === undefined || location.lon === undefined) return null;

  const metres = haversineMetres(
    { latitude: point.lat, longitude: point.lon },
    { latitude: location.lat, longitude: location.lon },
  );
  // Two decimal places: a card renders "1.2 km", and a full-precision float in
  // the response would be twelve digits of noise in every payload.
  return Math.round((metres / METRES_PER_KM) * 100) / 100;
}

/**
 * A price level, narrowed to the four `PRICE_LEVELS` allow.
 *
 * Narrowed rather than cast, because the value comes back out of a search index
 * rather than out of the column that has the CHECK constraint: a document
 * written by an older build, or by a source with a bug, must not put a `7` into
 * a response that three clients believe is one of four values.
 */
function priceLevelOf(value: unknown): PriceLevel | null {
  const level = num(value);
  return level !== null && (PRICE_LEVELS as readonly number[]).includes(level)
    ? (level as PriceLevel)
    : null;
}

/** The same narrowing for an event's format, and for the same reason. */
function eventFormatOf(value: unknown): EventFormat | null {
  const format = str(value);
  return format !== null && (EVENT_FORMATS as readonly string[]).includes(format)
    ? (format as EventFormat)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function ranges(value: unknown): DateRangeValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is DateRangeValue =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as DateRangeValue).gte === 'string' &&
      typeof (entry as DateRangeValue).lt === 'string',
  );
}
