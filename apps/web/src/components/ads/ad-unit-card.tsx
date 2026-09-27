'use client';

/**
 * One sponsored unit (TASK-094a · `ADS-1`).
 *
 * The label is drawn from the unit itself — `sponsored` is the literal `true`
 * on the wire, so there is no unit this component could render unlabelled —
 * and it is text, not a colour or an icon, so a screen reader hears it before
 * the headline (the link's accessible name starts with it).
 *
 * The link opens `unit.destination`, which is always a page on JEIGER (q503);
 * the click is reported as a beacon and never waits: see `reportAdClick`.
 */

import type { AdUnit } from '@jeiger/contracts';

import { reportAdClick } from '@/lib/client/ad-click';

export function AdUnitCard({
  unit,
  sponsoredLabel,
  ctaLabel,
}: {
  readonly unit: AdUnit;
  readonly sponsoredLabel: string;
  readonly ctaLabel: string;
}): React.JSX.Element {
  // The ladder is ascending by width; a slot tile is small, so the first
  // variant at least 320 px wide (or the widest there is) is plenty.
  const variants = unit.image?.variants ?? [];
  const image = variants.find((variant) => variant.width >= 320) ?? variants.at(-1);

  return (
    <article
      className="relative flex gap-3 rounded-md border border-border bg-surface p-3"
      data-testid="ad-unit"
      data-impression-id={unit.impressionId}
    >
      {image === undefined ? null : (
        // eslint-disable-next-line @next/next/no-img-element -- a signed CDN variant, sized by the API
        <img
          src={image.url}
          width={image.width}
          height={image.height}
          alt=""
          loading="lazy"
          className="size-16 shrink-0 rounded-sm object-cover"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-xs font-medium uppercase tracking-wide text-foreground-muted">
          {sponsoredLabel}
        </p>
        <h3 className="type-title truncate">
          {/*
           * A plain anchor, not `next/link`: a sponsored link leaves the page,
           * and its destination may be a redirect route (`/products/:id` →
           * `/biz/…#product`) whose soft navigation WebKit never completed. A
           * document navigation is also the case `sendBeacon` exists for.
           */}
          <a
            href={unit.destination}
            onClick={() => reportAdClick(unit.impressionId)}
            // The label leads the name, and the visible headline is inside it
            // (WCAG 2.5.3 "label in name").
            aria-label={`${sponsoredLabel}: ${unit.headline}`}
            className="jg-stretched focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {unit.headline}
          </a>
        </h3>
        {unit.body === null ? null : (
          <p className="line-clamp-2 text-sm text-foreground-muted">{unit.body}</p>
        )}
        <p aria-hidden="true" className="text-sm font-medium underline underline-offset-2">
          {ctaLabel}
        </p>
      </div>
    </article>
  );
}
