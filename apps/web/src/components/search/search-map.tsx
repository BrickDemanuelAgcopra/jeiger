'use client';

/**
 * The map half of `SRCH-1`'s "map search" (feature map §5).
 *
 * ## It draws pins and no basemap, and that is a decision
 *
 * `lib/map-projection.ts` carries the full argument. The short version: no
 * JEIGER document names a tile provider, `geo.geocoder_provider` ships `none`
 * for the same reason, and there is no config key to read. So the pane is a
 * real map — Web Mercator, drag to pan, wheel to zoom, "Search this area" —
 * with a graticule and a scale bar instead of imagery. A tile layer slots in
 * behind everything here when a provider is catalogued. PRD §12.
 *
 * ## It is a map, and it is also a list — because a map alone is not accessible
 *
 * A pin is a `<button>` in a real list, positioned by CSS. That means:
 *
 * - every pin is reachable by keyboard and has the result's name as its
 *   accessible name (WCAG 2.1.1, 4.1.2);
 * - focusing one highlights the matching row in the result list, and hovering a
 *   row highlights the pin — the two halves of the page stay connected without
 *   either being the only way in;
 * - a screen-reader user is not told "map" and left there: the pins *are* the
 *   results, announced as a list of them.
 *
 * Pan and zoom are pointer gestures, so they are **not** the only way to change
 * the viewport: the zoom buttons are real buttons, and the list below the map
 * is the complete result set regardless of what the viewport shows.
 *
 * ## "Search this area" is explicit, never automatic
 *
 * A map that re-queries as it moves fights the person using it — every
 * accidental drag throws away the results they were reading. So panning arms a
 * button and nothing else happens until it is pressed.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, cn } from '@jeiger/ui';
import type { MapBounds } from '@jeiger/contracts';

import {
  clampZoom,
  fitBounds,
  fromWorld,
  metresPerPixel,
  project,
  toWorld,
  unproject,
  viewportBounds,
  type Coordinates,
  type Viewport,
} from '@/lib/map-projection';

export interface MapPin {
  readonly id: string;
  readonly name: string;
  readonly coordinates: Coordinates;
  readonly sponsored: boolean;
}

export interface SearchMapProps {
  readonly pins: readonly MapPin[];
  /** The viewport the URL asked for, if any. Otherwise the pins are framed. */
  readonly initialBounds?: MapBounds | undefined;
  /** Pressed "Search this area" — the caller turns this into a new URL. */
  readonly onSearchArea: (bounds: MapBounds) => void;
  /**
   * Offer "Search this area" after a pan. Off for a map that only shows a
   * place (P52's event venue), where there is nothing to search.
   */
  readonly searchable?: boolean | undefined;
  /**
   * A tap on the map that was not a drag (`BIZ-2`'s map pin).
   *
   * Delivered from `pointerup` rather than from a `click` handler on the pane,
   * because a `click` on a non-interactive element is a pointer-only
   * affordance — and the keyboard equivalent is the caller's job, not this
   * pane's. `PinPicker` supplies it as two number fields beside the map.
   */
  readonly onPick?: ((point: Coordinates) => void) | undefined;
  /** The result the list is hovering, so the matching pin lifts. */
  readonly activeId?: string | undefined;
  readonly onActiveChange?: (id: string | undefined) => void;
  readonly onSelect?: (id: string) => void;
  readonly className?: string;
}

/** Until the pane is measured. Any positive size works; this avoids a zero divide. */
const FALLBACK_SIZE = { width: 640, height: 480 };

/** Pointer movement below this is a tap, not a drag. Roughly a fingertip's wobble. */
const TAP_SLOP_PX = 4;

export function SearchMap({
  pins,
  initialBounds,
  onSearchArea,
  searchable = true,
  onPick,
  activeId,
  onActiveChange,
  onSelect,
  className,
}: SearchMapProps): React.JSX.Element {
  const t = useTranslations('search.map');
  const headingId = useId();

  const pane = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(FALLBACK_SIZE);
  const [moved, setMoved] = useState(false);

  /** The pointer drag in progress: where it started, and the centre at that moment. */
  const drag = useRef<{ x: number; y: number; centre: Coordinates } | null>(null);

  /* The pane's real size, so the projection uses pixels rather than a guess. */
  useEffect(() => {
    const node = pane.current;
    if (node === null) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });

    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  /*
   * Two views, and the distinction is the whole of this component's state.
   *
   * The **seed** is derived: the viewport the URL named, or one that frames the
   * results. The **override** is where the person has panned or zoomed to, and
   * it wins until the seed changes — at which point it is discarded, because a
   * new result set should be framed rather than left off-screen.
   *
   * `seedKey` is what "changed" means, and it deliberately excludes the `pins`
   * array's identity: a new array holding the same results arrives on every
   * render, and reframing on every render would make panning impossible.
   */
  const seedKey = useMemo(
    () =>
      [
        pins.map((pin) => pin.id).join(','),
        initialBounds === undefined
          ? ''
          : `${initialBounds.north},${initialBounds.south},${initialBounds.east},${initialBounds.west}`,
        size.width,
        size.height,
      ].join('|'),
    [initialBounds, pins, size.height, size.width],
  );

  const seed = useMemo((): { centre: Coordinates; zoom: number } => {
    if (initialBounds !== undefined) {
      return {
        centre: {
          latitude: (initialBounds.north + initialBounds.south) / 2,
          longitude: (initialBounds.east + initialBounds.west) / 2,
        },
        zoom: fitBounds(
          [
            { latitude: initialBounds.north, longitude: initialBounds.west },
            { latitude: initialBounds.south, longitude: initialBounds.east },
          ],
          size,
        ).zoom,
      };
    }
    return fitBounds(
      pins.map((pin) => pin.coordinates),
      size,
    );
  }, [initialBounds, pins, size]);

  const [override, setOverride] = useState<{ centre: Coordinates; zoom: number } | null>(null);
  const [lastSeedKey, setLastSeedKey] = useState(seedKey);

  /*
   * Adjusting state during render, which is React's own documented answer to
   * "reset some state when a prop changes" — and the right one here. The
   * alternative is an effect, which renders the *stale* view once and then
   * corrects it: a visible jump of the whole map on every new search.
   */
  if (lastSeedKey !== seedKey) {
    setLastSeedKey(seedKey);
    setOverride(null);
    setMoved(false);
  }

  const view = override ?? seed;

  const viewport: Viewport = useMemo(
    () => ({ centre: view.centre, zoom: view.zoom, width: size.width, height: size.height }),
    [size.height, size.width, view],
  );

  const zoomBy = useCallback(
    (delta: number) => {
      setOverride((current) => {
        const from = current ?? seed;
        return { centre: from.centre, zoom: clampZoom(from.zoom + delta) };
      });
      setMoved(true);
    },
    [seed],
  );

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      // Only a primary-button drag on the pane itself. A pin's own pointer
      // events are its button's.
      if (event.button !== 0) return;

      drag.current = { x: event.clientX, y: event.clientY, centre: view.centre };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [view],
  );

  const endPointer = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const start = drag.current;
      drag.current = null;

      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }

      // A pointer that went down and came up without travelling is a tap on a
      // place, not a pan. Anything further is a drag that has already moved the
      // viewport and must not also drop a pin.
      if (start === null || onPick === undefined) return;
      const travelled = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (travelled > TAP_SLOP_PX) return;

      const bounds = event.currentTarget.getBoundingClientRect();
      onPick(
        unproject({ x: event.clientX - bounds.left, y: event.clientY - bounds.top }, viewport),
      );
    },
    [onPick, viewport],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const start = drag.current;
      if (start === null) return;

      // Pan in *world* pixels, then convert back — the only correct way, since
      // a degree of longitude is a different number of pixels at every latitude.
      const world = toWorld(start.centre, view.zoom);
      const next = fromWorld(
        { x: world.x - (event.clientX - start.x), y: world.y - (event.clientY - start.y) },
        view.zoom,
      );

      setOverride({ centre: next, zoom: view.zoom });
      setMoved(true);
    },
    [view],
  );

  const scale = useMemo(() => scaleBar(viewport), [viewport]);

  return (
    <section aria-labelledby={headingId} className={cn('flex flex-col gap-2', className)}>
      <h2 id={headingId} className="sr-only">
        {t('heading')}
      </h2>

      <div
        ref={pane}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        className={cn(
          'relative isolate h-[28rem] w-full touch-none overflow-hidden rounded-lg',
          'border border-border bg-surface-muted',
          // A drag cursor, but never `select-none` on the pins' labels: the
          // names have to stay selectable for anybody copying an address.
          'cursor-grab active:cursor-grabbing',
        )}
      >
        <Graticule viewport={viewport} />

        {/*
          A real list, positioned. See the header: this is what makes the map
          keyboard-reachable and what a screen reader is given instead of a
          picture it cannot see.
        */}
        <ul className="contents">
          {pins.map((pin) => {
            const point = project(pin.coordinates, viewport);
            const visible =
              point.x >= -40 &&
              point.y >= -40 &&
              point.x <= size.width + 40 &&
              point.y <= size.height + 40;
            if (!visible) return null;

            const active = pin.id === activeId;

            return (
              <li key={pin.id} className="contents">
                <button
                  type="button"
                  onClick={() => onSelect?.(pin.id)}
                  onFocus={() => onActiveChange?.(pin.id)}
                  onBlur={() => onActiveChange?.(undefined)}
                  onPointerEnter={() => onActiveChange?.(pin.id)}
                  onPointerLeave={() => onActiveChange?.(undefined)}
                  // Position is computed per render, so it cannot be a class.
                  // `style-src-attr` permits the attribute; see `lib/security/csp.ts`.
                  style={{ left: `${point.x}px`, top: `${point.y}px` }}
                  className={cn(
                    'absolute z-10 -translate-x-1/2 -translate-y-full rounded-full p-1',
                    'transition-transform duration-(--dur-fast) motion-reduce:transition-none',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'z-20 scale-125 text-brand' : 'text-foreground',
                  )}
                >
                  <Icon
                    name="map-pin"
                    className="size-6 drop-shadow"
                    fill={pin.sponsored ? 'currentColor' : 'none'}
                  />
                  <span className="sr-only">{pin.name}</span>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="absolute top-3 right-3 z-30 flex flex-col gap-1">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-label={t('zoomIn')}
            onClick={() => zoomBy(1)}
          >
            <Icon name="plus" className="size-4" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-label={t('zoomOut')}
            onClick={() => zoomBy(-1)}
          >
            <Icon name="minus" className="size-4" />
          </Button>
        </div>

        {moved && searchable ? (
          <div className="absolute inset-x-0 bottom-3 z-30 flex justify-center">
            <Button type="button" onClick={() => onSearchArea(viewportBounds(viewport))}>
              <Icon name="search" className="size-4" />
              {t('searchThisArea')}
            </Button>
          </div>
        ) : null}

        {/* The scale bar, which is the only honest reading of distance a map
            with no imagery can offer. */}
        <p className="absolute bottom-3 left-3 z-30 flex items-center gap-2 text-xs text-foreground-muted">
          <span
            aria-hidden="true"
            style={{ width: `${scale.pixels}px` }}
            className="h-2 border-x border-b border-foreground-muted"
          />
          {scale.label}
        </p>
      </div>

      {/* Stated rather than implied: somebody who expected a street map should
          be told why there is not one, not left wondering if it failed to load. */}
      <p className="text-xs text-foreground-subtle">{t('noBasemap')}</p>
    </section>
  );
}

/**
 * Latitude and longitude lines at whole degrees.
 *
 * Not decoration: with no imagery they are the only cue that a drag moved
 * anything, and they give the pins a frame of reference. `aria-hidden`, because
 * they convey nothing a reader needs.
 */
function Graticule({ viewport }: { readonly viewport: Viewport }): React.JSX.Element {
  const bounds = viewportBounds(viewport);

  // One line per degree while that is a sensible number, then coarser. Without
  // this a zoomed-out view draws 360 lines nobody can see.
  const step = degreeStep(bounds.east - bounds.west);

  const verticals: number[] = [];
  for (let lon = Math.ceil(bounds.west / step) * step; lon <= bounds.east; lon += step) {
    verticals.push(project({ latitude: viewport.centre.latitude, longitude: lon }, viewport).x);
  }

  const horizontals: number[] = [];
  for (let lat = Math.ceil(bounds.south / step) * step; lat <= bounds.north; lat += step) {
    horizontals.push(project({ latitude: lat, longitude: viewport.centre.longitude }, viewport).y);
  }

  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 size-full text-border"
      width={viewport.width}
      height={viewport.height}
    >
      {verticals.map((x) => (
        <line key={`v${x}`} x1={x} y1={0} x2={x} y2={viewport.height} stroke="currentColor" />
      ))}
      {horizontals.map((y) => (
        <line key={`h${y}`} x1={0} y1={y} x2={viewport.width} y2={y} stroke="currentColor" />
      ))}
    </svg>
  );
}

function degreeStep(span: number): number {
  for (const step of [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30]) {
    if (span / step <= 12) return step;
  }
  return 60;
}

/**
 * A round distance and how many pixels represent it.
 *
 * Chosen from a fixed ladder so the bar reads "500 m" rather than "437 m" —
 * the number is the point, and a scale bar with an arbitrary one is harder to
 * use than no scale bar.
 */
function scaleBar(viewport: Viewport): { pixels: number; label: string } {
  const perPixel = metresPerPixel(viewport);
  const candidates = [10, 25, 50, 100, 250, 500, 1_000, 2_000, 5_000, 10_000, 25_000, 100_000];

  const metres = candidates.find((value) => value / perPixel >= 60) ?? candidates.at(-1) ?? 100;
  const pixels = Math.round(metres / perPixel);

  return {
    pixels,
    label: metres >= 1_000 ? `${metres / 1_000} km` : `${metres} m`,
  };
}
