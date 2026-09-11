'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { formatMoneyCompact } from '../lib/money.js';
import { Badge } from './badge.js';
import { Card } from './card.js';
import { Icon } from './icon.js';

export interface BusinessSummary {
  id: string;
  name: string;
  /** Category line, e.g. `Izakaya · Venue-capable`. */
  category: string;
  imageUrl?: string;
  /** Pre-formatted distance, e.g. `0.8 km`. Units are a locale decision the caller owns. */
  distance?: string;
  /** Seated capacity, for venue-capable businesses. */
  capacity?: number;
  /** Venue hire fee in minor units. `0` renders "No fee". */
  venueFeeMinor?: number;
  currency?: string;
  /** 0–5, one decimal. */
  rating?: number;
  reviewCount?: number;
  /** Can host an event (feature map §9, §11). */
  venueCapable?: boolean;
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
    distance,
    capacity,
    venueFeeMinor,
    currency,
    rating,
    reviewCount,
    venueCapable,
  } = business;

  const meta = [category, capacity === undefined ? null : `capacity ${capacity}`, distance].filter(
    Boolean,
  );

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
          <p className="type-caption mt-1 flex items-center gap-1 text-foreground-muted">
            <Icon name="star" className="size-3.5 text-brand" />
            <span aria-hidden="true">{rating.toFixed(1)}</span>
            <span className="sr-only">{rating.toFixed(1)} out of 5</span>
            {reviewCount === undefined ? null : <span>({reviewCount})</span>}
          </p>
        )}
      </div>

      <div className="z-10 flex shrink-0 items-center gap-2.5">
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
