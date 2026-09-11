/**
 * `LocalBusiness` structured data for a listing page (feature map §9).
 *
 * ## Why a directory emits this at all
 *
 * A listing page's whole job is to be findable, and a rating, an address, an
 * opening-hours table and a price range are precisely what a search engine
 * renders as a rich result. Everything below is already on the page in visible
 * HTML — that is the rule structured data has to obey, and the reason nothing
 * here is invented for the crawler's benefit.
 *
 * ## It carries the nonce
 *
 * The CSP is nonce-based with `'strict-dynamic'`. A `type="application/ld+json"`
 * block is a data block rather than executable script, and browsers differ on
 * whether `script-src` applies to it; Google's own strict-CSP guidance is to
 * nonce it. The nonce costs nothing and removes the question — and the
 * alternative failure is silent, which is the worst kind for a thing whose only
 * consumer is a crawler nobody watches.
 *
 * ## `dangerouslySetInnerHTML`, and why it is safe here
 *
 * The content is `JSON.stringify` output, not user HTML, and the one escape a
 * JSON payload inside `<script>` actually needs is `</script>` appearing in a
 * string — which {@link serialise} handles. React's normal escaping cannot be
 * used: it would encode the quotes and produce invalid JSON.
 */

import type { ApiBusiness, ApiSchedule } from '@/lib/server/business';

export interface BusinessJsonLdProps {
  readonly business: ApiBusiness;
  readonly schedule: ApiSchedule | null;
  readonly rating: number | null;
  readonly reviewCount: number;
  readonly imageUrls: readonly string[];
  /** This listing's canonical URL, absolute. */
  readonly url: string;
  readonly nonce?: string | undefined;
}

/** `WEEKDAYS` in schema.org's vocabulary, indexed by the same 0–6 the API uses. */
const SCHEMA_DAYS = [
  'https://schema.org/Sunday',
  'https://schema.org/Monday',
  'https://schema.org/Tuesday',
  'https://schema.org/Wednesday',
  'https://schema.org/Thursday',
  'https://schema.org/Friday',
  'https://schema.org/Saturday',
] as const;

export function BusinessJsonLd({
  business,
  schedule,
  rating,
  reviewCount,
  imageUrls,
  url,
  nonce,
}: BusinessJsonLdProps): React.JSX.Element {
  const payload: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    '@id': url,
    name: business.name,
    url,
    ...(business.description === null ? {} : { description: business.description }),
    ...(imageUrls.length === 0 ? {} : { image: [...imageUrls] }),
    ...(business.phone === null ? {} : { telephone: business.phone }),
    // The listing's own website, which is a *different* URL from this page.
    ...(business.website === null ? {} : { sameAs: [business.website] }),
    ...(business.priceLevel === null ? {} : { priceRange: '$'.repeat(business.priceLevel) }),
    ...(business.address === null
      ? {}
      : {
          address: {
            '@type': 'PostalAddress',
            ...(business.address.line1 === null || business.address.line1 === undefined
              ? {}
              : { streetAddress: business.address.line1 }),
            ...(business.address.city === null || business.address.city === undefined
              ? {}
              : { addressLocality: business.address.city }),
            ...(business.address.region === null || business.address.region === undefined
              ? {}
              : { addressRegion: business.address.region }),
            ...(business.address.postalCode === null || business.address.postalCode === undefined
              ? {}
              : { postalCode: business.address.postalCode }),
            ...(business.address.country === null || business.address.country === undefined
              ? {}
              : { addressCountry: business.address.country }),
          },
        }),
    ...(business.coordinates === null
      ? {}
      : {
          geo: {
            '@type': 'GeoCoordinates',
            latitude: business.coordinates.latitude,
            longitude: business.coordinates.longitude,
          },
        }),
    /*
     * Emitted only when the aggregate is *displayed*.
     *
     * `REV-1` withholds a rating below `review.min_reviews_for_display`, and
     * `VisibleAggregateSchema` answers that as `rating: null`. Publishing a
     * number the page itself declines to show would be structured data that
     * contradicts the visible content — which is the one thing every search
     * engine's guidelines forbid outright.
     */
    ...(rating === null || reviewCount === 0
      ? {}
      : {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: rating,
            reviewCount,
            bestRating: 5,
            worstRating: 1,
          },
        }),
    ...openingHours(schedule),
  };

  return (
    <script
      type="application/ld+json"
      {...(nonce === undefined ? {} : { nonce })}
      dangerouslySetInnerHTML={{ __html: serialise(payload) }}
    />
  );
}

/**
 * The regular weekly hours as `OpeningHoursSpecification`.
 *
 * Only the regular schedule. Special dates, holiday templates and closures are
 * rendered on the page, but schema.org's `validFrom`/`validThrough` shape for
 * them is not something a crawler acts on for a one-off date, and emitting a
 * hundred entries for an adopted holiday template would bury the weekly hours
 * that are the point.
 */
function openingHours(schedule: ApiSchedule | null): Record<string, unknown> {
  if (schedule === null) return {};

  const specifications = Object.entries(schedule.weekly).flatMap(([day, intervals]) => {
    const dayOfWeek = SCHEMA_DAYS[Number(day)];
    if (dayOfWeek === undefined) return [];

    return (intervals ?? []).map((interval) => ({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek,
      opens: interval.opens,
      closes: interval.closes,
    }));
  });

  return specifications.length === 0 ? {} : { openingHoursSpecification: specifications };
}

/**
 * JSON for an HTML `<script>` element.
 *
 * The only sequence that can break out of a script block is `</script`, and an
 * HTML parser is case-insensitive about it — so it is matched that way and the
 * slash is escaped as `<`, which is identical JSON and inert HTML. `<!--`
 * is escaped for the same reason: it opens a comment the parser then hunts for
 * the end of.
 */
function serialise(payload: unknown): string {
  return JSON.stringify(payload)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
}
