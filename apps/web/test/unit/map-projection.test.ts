/**
 * Web Mercator — the arithmetic behind `SRCH-1`'s map search.
 *
 * Four properties, each of which produces a visibly broken map when it breaks
 * and none of which is visible in code review:
 *
 * 1. **the round trip** — pan by a pixel and back and you are where you were;
 * 2. **the poles are clamped** — Mercator is undefined at ±90°, and an
 *    unclamped latitude puts a pin at `-Infinity` pixels, which renders as
 *    nothing and debugs as nothing;
 * 3. **`fitBounds` frames the results** — including the one-pin case, whose
 *    bounding box has zero size and whose zoom would otherwise be infinite;
 * 4. **the scale is latitude-corrected** — Mercator distorts with latitude, so
 *    a scale bar computed at the equator is wrong by a factor of two over
 *    northern Europe.
 */

import { describe, expect, it } from 'vitest';
import { MapBoundsSchema } from '@jeiger/contracts';

import {
  clampLatitude,
  clampZoom,
  fitBounds,
  fromWorld,
  MAX_LATITUDE,
  MAX_ZOOM,
  metresPerPixel,
  MIN_ZOOM,
  project,
  SINGLE_RESULT_ZOOM,
  toWorld,
  unproject,
  viewportBounds,
  type Viewport,
} from '@/lib/map-projection';

const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };
const SIZE = { width: 800, height: 600 };

function viewport(overrides: Partial<Viewport> = {}): Viewport {
  return { centre: LONDON, zoom: 12, ...SIZE, ...overrides };
}

describe('the projection round trip', () => {
  it('returns the same coordinate it was given', () => {
    for (const point of [LONDON, TOKYO, { latitude: 0, longitude: 0 }]) {
      const back = fromWorld(toWorld(point, 12), 12);

      expect(back.latitude).toBeCloseTo(point.latitude, 9);
      expect(back.longitude).toBeCloseTo(point.longitude, 9);
    }
  });

  it('survives a pixel round trip through the viewport', () => {
    // This is the pan: the drag works in screen pixels and reports degrees.
    const view = viewport();
    const pixel = project(TOKYO, { ...view, centre: TOKYO });
    const back = unproject(pixel, { ...view, centre: TOKYO });

    expect(back.latitude).toBeCloseTo(TOKYO.latitude, 9);
    expect(back.longitude).toBeCloseTo(TOKYO.longitude, 9);
  });

  it('puts the centre in the middle of the pane', () => {
    const point = project(LONDON, viewport());

    expect(point.x).toBeCloseTo(SIZE.width / 2, 6);
    expect(point.y).toBeCloseTo(SIZE.height / 2, 6);
  });

  it('doubles the distance between two points for every zoom level', () => {
    const near = toWorld(LONDON, 10);
    const far = toWorld({ ...LONDON, longitude: LONDON.longitude + 1 }, 10);

    const nearer = toWorld(LONDON, 11);
    const farther = toWorld({ ...LONDON, longitude: LONDON.longitude + 1 }, 11);

    expect(farther.x - nearer.x).toBeCloseTo((far.x - near.x) * 2, 6);
  });
});

describe('the poles', () => {
  it('clamps rather than producing an infinity', () => {
    expect(clampLatitude(90)).toBe(MAX_LATITUDE);
    expect(clampLatitude(-90)).toBe(-MAX_LATITUDE);

    // The thing that actually breaks: `tan(π/2)` runs away.
    expect(Number.isFinite(toWorld({ latitude: 90, longitude: 0 }, 10).y)).toBe(true);
    expect(Number.isFinite(toWorld({ latitude: -90, longitude: 0 }, 10).y)).toBe(true);
  });

  it('clamps the zoom to a range the world has tiles for', () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
  });
});

describe('viewportBounds', () => {
  it('produces bounds the shared schema accepts', () => {
    // `MapBoundsSchema` refines that south is at or below north. It holds by
    // construction because y increases southwards — and getting it wrong would
    // make every map search a 400.
    expect(MapBoundsSchema.safeParse(viewportBounds(viewport())).success).toBe(true);
  });

  it('contains the centre', () => {
    const bounds = viewportBounds(viewport());

    expect(bounds.south).toBeLessThan(LONDON.latitude);
    expect(bounds.north).toBeGreaterThan(LONDON.latitude);
    expect(bounds.west).toBeLessThan(LONDON.longitude);
    expect(bounds.east).toBeGreaterThan(LONDON.longitude);
  });

  it('stays inside the legal range even zoomed all the way out', () => {
    const bounds = viewportBounds(viewport({ zoom: MIN_ZOOM }));

    expect(MapBoundsSchema.safeParse(bounds).success).toBe(true);
    expect(bounds.west).toBeGreaterThanOrEqual(-180);
    expect(bounds.east).toBeLessThanOrEqual(180);
  });
});

describe('fitBounds', () => {
  it('frames two points so both are inside the pane', () => {
    const { centre, zoom } = fitBounds([LONDON, TOKYO], SIZE);
    const view: Viewport = { centre, zoom, ...SIZE };

    for (const point of [LONDON, TOKYO]) {
      const pixel = project(point, view);
      expect(pixel.x).toBeGreaterThanOrEqual(0);
      expect(pixel.x).toBeLessThanOrEqual(SIZE.width);
      expect(pixel.y).toBeGreaterThanOrEqual(0);
      expect(pixel.y).toBeLessThanOrEqual(SIZE.height);
    }
  });

  it('zooms in close for a single result rather than to infinity', () => {
    // A bounding box of zero size makes the arithmetic `log2(width / 0)`.
    const { centre, zoom } = fitBounds([LONDON], SIZE);

    expect(zoom).toBe(SINGLE_RESULT_ZOOM);
    expect(centre).toEqual(LONDON);
  });

  it('points at Null Island with nothing to frame', () => {
    // Deliberately not a city: a map that defaults to one makes a claim about
    // where the visitor is.
    const { centre, zoom } = fitBounds([], SIZE);

    expect(centre).toEqual({ latitude: 0, longitude: 0 });
    expect(zoom).toBe(MIN_ZOOM);
  });

  it('frames a cluster tighter than a spread', () => {
    const cluster = fitBounds(
      [LONDON, { latitude: LONDON.latitude + 0.01, longitude: LONDON.longitude + 0.01 }],
      SIZE,
    );
    const spread = fitBounds([LONDON, TOKYO], SIZE);

    expect(cluster.zoom).toBeGreaterThan(spread.zoom);
  });
});

describe('metresPerPixel', () => {
  it('is smaller at higher latitudes, which is the Mercator correction', () => {
    // Without the `cos(latitude)` term a scale bar over northern Europe is
    // wrong by a factor of two — confidently, which is the worst kind.
    const equator = metresPerPixel(viewport({ centre: { latitude: 0, longitude: 0 } }));
    const london = metresPerPixel(viewport());

    expect(london).toBeLessThan(equator);
    expect(london / equator).toBeCloseTo(Math.cos((51.5074 * Math.PI) / 180), 3);
  });

  it('halves for every zoom level', () => {
    expect(metresPerPixel(viewport({ zoom: 13 }))).toBeCloseTo(
      metresPerPixel(viewport({ zoom: 12 })) / 2,
      6,
    );
  });
});
