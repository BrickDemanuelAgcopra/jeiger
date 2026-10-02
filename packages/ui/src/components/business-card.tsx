'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { formatMoneyCompact } from '../lib/money.js';
import { Badge } from './badge.js';
import { Card } from './card.js';
import { Icon } from './icon.js';
import { RatingStars } from './rating-stars.js';

/**
 * The open/closed state a card shows, as the search index can answer it
 * (`SearchOpenStateSchema`, `BIZ-6`).
 *
 * `label` is already formatted and already localised — "Closes 23:00" is a time
 * in the *listing's* timezone, not the viewer's, and a component has no way to
 * know which zone an instant should be rendered in. `lib/server/business.ts` in
 * `apps/web` formats it; this renders it.
 */
export interface BusinessOpenState {
  state: 'open' | 'closed' | 'closed_temporarily' | 'closed_permanently';
  label?: string;
}

export interface BusinessSummary {
  id: string;
  name: string;
  /** Category line, e.g. `Izakaya · Venue-capable`. */
  category: string;
  imageUrl?: string;
  /**
   * The image's variant ladder, as a `srcset`.
   *
   * The card's image is a 56-pixel square, so without this a browser fetches
   * whatever `imageUrl` points at — which for a media pipeline that produces a
   * `large` rung is a 1280-pixel image for a thumbnail.
   */
  imageSrcSet?: string;
  /** Pre-formatted distance, e.g. `0.8 km`. Units are a locale decision the caller owns. */
  distance?: string;
  /** Seated capacity, for venue-capable businesses. */
  capacity?: number;
  /** Venue hire fee in minor units. `0` renders "No fee". */
  venueFeeMinor?: number;
  currency?: string;
  /** 0–5, one decimal. `null` is "not enough reviews to show one" — see `RatingStars`. */
  rating?: number | null;
  reviewCount?: number;
  /** Can host an event (feature map §9, §11). */
  venueCapable?: boolean;

  /* --- `BIZ-6`'s remaining card fields ----------------------------------- */

  /** 1–4, rendered as `$`…`$$$$`. */
  priceLevel?: 1 | 2 | 3 | 4;
  openState?: BusinessOpenState;
  /** `SRCH-5`: a pinned result says so, and nothing else does. */
  sponsored?: boolean;
  /** `computeBusinessBadges` output — claimed, verified, licensed, hot & new. */
  badges?: readonly string[];
  /**
   * `BIZ-6`'s "AI snippet". Today it is the matched fragments OpenSearch
   * returns; `AI-1`/P84 replaces the contents of this field rather than adding
   * a second one, which is why it is one string and not a union.
   */
  snippet?: string;
  /**
   * §9's "popular offerings" — the names of this listing's own products that
   * its reviewers keep mentioning, best first (`AI-1`/P84b).
   *
   * **The platform's names, never a model's rewording of them**: the card links
   * to the listing, so a reader who goes looking for "Tonkotsu ramen" has to
   * find that row on the menu. Absent or empty for every listing with no
   * digest, which is every listing until an operator turns
   * `ai_business_digest` on.
   */
  popularOfferings?: readonly string[];
  /**
   * q996 · an enterprise unit's creative: its headline and body drawn in place
   * of the snippet, and the co-brand line already worded by the surface
   * ("With Corner Café"). Present only on a sponsored result that has one.
   */
  promotion?: {
    readonly headline: string;
    readonly body?: string | null;
    readonly coBrandLabel?: string;
    /** q998 · the partner's logo, drawn beside the label; decorative (the label names it). */
    readonly coBrandLogoUrl?: string;
  };
}

export interface BusinessCardProps {
  business: BusinessSummary;
  /** Turns the card into a link to the business detail page (feature map §9). */
  href?: string;
  onSelect?: (business: BusinessSummary) => void;
  /** Highlight as the chosen venue in an event form. */
  selected?: boolean;
  /** Trailing controls — "Choose venue", "Request availability". */
  actions?: ReactNode;
  /** Heading level for the business name — see `ProductCard.headingLevel`. */
  headingLevel?: 2 | 3 | 4;
  className?: string;
  locale?: string;
}

/**
 * The business result card (feature map §9): search results, venue pickers, the
 * chosen-venue panel in the event form.
 *
 * Exactly one interactive element covers the card — the name, stretched over
 * the surface — so a list of twenty results is twenty tab stops rather than
 * sixty. Trailing `actions` sit above that overlay and stay separately
 * reachable.
 *
 * The rating renders as text (`4.6 out of 5`) alongside the numeral, because a
 * star row conveys nothing to a screen reader.
 */
export function BusinessCard({
  business,
  href,
  onSelect,
  selected,
  actions,
  headingLevel = 3,
  className,
  locale,
}: BusinessCardProps) {
  const Heading = `h${headingLevel}` as const;
  const {
    name,
    category,
    imageUrl,
    imageSrcSet,
    distance,
    capacity,
    venueFeeMinor,
    currency,
    rating,
    reviewCount,
    venueCapable,
    priceLevel,
    openState,
    sponsored,
    badges,
    snippet,
    promotion,
    popularOfferings,
  } = business;

  const offerings = popularOfferings ?? [];

  const meta = [
    category,
    priceLevel === undefined ? null : '$'.repeat(priceLevel),
    capacity === undefined ? null : `capacity ${capacity}`,
    distance,
  ].filter(Boolean);

  return (
    <Card
      data-slot="business-card"
      variant={selected ? 'outline' : 'default'}
      className={cn(
        'relative isolate flex-row items-center gap-3.5 p-3.5',
        selected && 'border-brand bg-brand-soft',
        className,
      )}
    >
      {imageUrl ? (
        <img
          src={imageUrl}
          {...(imageSrcSet === undefined ? {} : { srcSet: imageSrcSet, sizes: '56px' })}
          alt=""
          className="size-14 shrink-0 rounded-sm object-cover"
          loading="lazy"
        />
      ) : (
        <span aria-hidden="true" className="jg-placeholder size-14 shrink-0 rounded-sm" />
      )}

      <div className="min-w-0 flex-1">
        <Heading className="type-title truncate">
          {(href ?? onSelect) ? (
            <a
              href={href ?? '#'}
              onClick={
                onSelect
                  ? (event) => {
                      if (!href) event.preventDefault();
                      onSelect(business);
                    }
                  : undefined
              }
              className="jg-stretched focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            >
              {name}
            </a>
          ) : (
            name
          )}
        </Heading>
        <p className="type-caption truncate text-foreground-muted">{meta.join(' · ')}</p>
        {rating === undefined ? null : (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <RatingStars
              value={rating}
              size="sm"
              {...(reviewCount === undefined ? {} : { count: reviewCount })}
            />
            {openState === undefined ? null : <OpenBadge open={openState} />}
          </p>
        )}
        {promotion === undefined ? null : (
          <div data-slot="promotion" className="mt-1">
            <p className="type-caption line-clamp-1 font-medium text-foreground">
              {promotion.headline}
            </p>
            {promotion.body === undefined || promotion.body === null ? null : (
              <p className="type-caption line-clamp-2 text-foreground-muted">{promotion.body}</p>
            )}
            {promotion.coBrandLabel === undefined ? null : (
              <p
                data-slot="co-brand"
                className="type-caption flex items-center gap-1.5 truncate text-foreground-subtle"
              >
                {promotion.coBrandLogoUrl === undefined ? null : (
                  <img
                    src={promotion.coBrandLogoUrl}
                    alt=""
                    loading="lazy"
                    data-slot="co-brand-logo"
                    className="size-4 shrink-0 rounded-xs object-contain"
                  />
                )}
                {promotion.coBrandLabel}
              </p>
            )}
          </div>
        )}
        {snippet === undefined || promotion !== undefined ? null : (
          // `line-clamp-2`, because a highlighted fragment is arbitrary length
          // and a result list whose rows differ in height is a list nobody can
          // scan. The full text is on the detail page.
          <p className="type-caption mt-1 line-clamp-2 text-foreground-muted">{snippet}</p>
        )}
        {offerings.length === 0 ? null : (
          // One truncated line rather than a row of chips: a card is 56 pixels
          // tall and a list whose rows differ in height is a list nobody can
          // scan. The label is a word, not an icon — "Popular" beside three
          // dish names is the whole message.
          <p
            data-slot="popular-offerings"
            className="type-caption mt-1 truncate text-foreground-muted"
          >
            <span className="text-foreground-subtle">Popular: </span>
            {offerings.join(' · ')}
          </p>
        )}
      </div>

      <div className="z-10 flex shrink-0 items-center gap-2.5">
        {/*
          `SRCH-5`: "Sponsored/featured results with clear labeling". First in
          the trailing group and never abbreviated — a paid placement that a
          reader has to work out is not labelled.
        */}
        {sponsored ? (
          <Badge tone="glass" mono size="sm">
            Sponsored
          </Badge>
        ) : null}
        {(badges ?? []).map((badge) => (
          <Badge key={badge} tone="solid" mono size="sm">
            {badge.replaceAll('_', ' ')}
          </Badge>
        ))}
        {venueCapable ? (
          <Badge tone="uv" mono size="sm">
            venue
          </Badge>
        ) : null}
        {venueFeeMinor === undefined || currency === undefined ? null : (
          <span className="text-right">
            <span className="type-price block">
              {venueFeeMinor === 0 ? 'No fee' : formatMoneyCompact(venueFeeMinor, currency, locale)}
            </span>
            <span className="type-caption block text-foreground-subtle">venue pricing</span>
          </span>
        )}
        {actions}
      </div>
    </Card>
  );
}

/**
 * Open, closed, or closed for good (`BIZ-6`).
 *
 * Never colour alone — the word is always there (WCAG 1.4.1) — and the
 * permanent case is deliberately distinguished from the ordinary one, because
 * "Closed" on a listing that has shut down for good sends somebody to a locked
 * door tomorrow.
 */
function OpenBadge({ open }: { open: BusinessOpenState }) {
  const word =
    open.state === 'open'
      ? 'Open'
      : open.state === 'closed_permanently'
        ? 'Permanently closed'
        : open.state === 'closed_temporarily'
          ? 'Temporarily closed'
          : 'Closed';

  return (
    <span
      data-slot="open-state"
      data-state={open.state}
      className={cn(
        'type-caption inline-flex items-center gap-1',
        open.state === 'open' ? 'text-success' : 'text-foreground-muted',
      )}
    >
      <Icon name="clock" className="size-3.5" />
      {word}
      {open.label === undefined ? null : (
        <span className="text-foreground-subtle">{open.label}</span>
      )}
    </span>
  );
}
