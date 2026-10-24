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
 * the click is reported as a beacon and never waits: see `reportAdClick`. An
 * organization's unit carries its id there (`?jeiger_unit=`, q987), so the
 * listing's Website link can hand it to the brand's own site; it also draws its
 * co-brand partner (q996) and, when it has one, a call button to its
 * call-tracking number (q987) — a second link above the stretched one.
 */

import {
  adUnitImage,
  handoffUnitOf,
  trackingPhoneHref,
  withAdUnit,
  type AdUnit,
} from '@jeiger/contracts';

import { reportAdClick } from '@/lib/client/ad-click';
import { glassPanel } from '@/lib/glass';

export function AdUnitCard({
  unit,
  sponsoredLabel,
  ctaLabel,
  coBrandLabel,
  callLabel,
}: {
  readonly unit: AdUnit;
  readonly sponsoredLabel: string;
  readonly ctaLabel: string;
  /** "With Corner Café", worded by the caller; absent for a unit with no partner. */
  readonly coBrandLabel?: string | undefined;
  /** The call button's name; drawn only when the unit has a tracking number. */
  readonly callLabel: string;
}): React.JSX.Element {
  // A slot tile is small: the first rung at least 320 px wide, or the widest.
  const image = adUnitImage(unit);

  return (
    <article
      className={glassPanel('relative flex gap-3 p-3')}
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
            href={withAdUnit(unit.destination, handoffUnitOf(unit))}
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
        {coBrandLabel === undefined ? null : (
          <p
            className="flex items-center gap-1.5 truncate text-xs text-foreground-muted"
            data-testid="ad-unit-co-brand"
          >
            {/* q998 · the partner's logo, by its page's `branding` rule; the name says who. */}
            {unit.coBrand?.logo === undefined ? null : (
              // eslint-disable-next-line @next/next/no-img-element -- a signed CDN rendition, sized by the API
              <img
                src={unit.coBrand.logo.url}
                width={unit.coBrand.logo.width}
                height={unit.coBrand.logo.height}
                alt=""
                loading="lazy"
                className="size-5 shrink-0 rounded-sm object-contain"
                data-testid="ad-unit-co-brand-logo"
              />
            )}
            {coBrandLabel}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <p aria-hidden="true" className="text-sm font-medium underline underline-offset-2">
            {ctaLabel}
          </p>
          {unit.trackingPhone === undefined ? null : (
            <a
              href={trackingPhoneHref(unit.trackingPhone)}
              className="relative z-10 text-sm font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="ad-unit-call"
            >
              {callLabel}
            </a>
          )}
        </div>
      </div>
    </article>
  );
}
