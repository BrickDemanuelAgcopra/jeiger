/**
 * Web Mercator, in about eighty lines — the arithmetic behind the search map
 * (`SRCH-1`, feature map §5).
 *
 * ## There is no basemap, and that is a decision rather than an omission
 *
 * Nothing in the JEIGER documents names a map tile provider. Feature map §4
 * puts "Geocoder/map provider config" under Super Admin and P15 catalogued
 * `geo.geocoder_provider`, which ships **`none`** for a stated reason: a vendor
 * with a credential attached is a deployment decision, and selecting Nominatim
 * by default would be using somebody's donated infrastructure without asking.
 * The same argument applies to tiles, and there is no `geo.map_tile_url` key to
 * read — so this map draws pins, a scale bar and a graticule, and no imagery.
 * Recorded in PRD §12.
 *
 * What that costs is context. What it buys is a map pane with no new
 * dependency, no third-party origin in the CSP's `img-src`, and no request
 * leaving the browser to a vendor who would learn where every JEIGER visitor is
 * looking. When a tile provider is catalogued, a raster layer goes *behind*
 * everything here and none of this changes.
 *
 * ## Pure, and therefore testable
 *
 * `project`, `unproject`, `boundsForCentre` and `fitBounds` are total functions
 * over numbers. `test/unit/map-projection` asserts the round trip and the two
 * properties that a map gets visibly wrong when they are broken: that panning
 * by a pixel and back returns the same point, and that a latitude near the pole
 * does not produce an infinity.
 */

import type { MapBounds } from '@jeiger/contracts';

export interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
}

export interface PixelPoint {
  readonly x: number;
  readonly y: number;
}

export interface Viewport {
  readonly centre: Coordinates;
  /** Web Mercator zoom: the world is `256 · 2^zoom` pixels across. */
  readonly zoom: number;
  readonly width: number;
  readonly height: number;
}

/** One tile edge, in pixels. The Web Mercator constant; nothing here is configurable. */
const TILE = 256;

/**
 * Mercator is undefined at the poles, so the projection is clamped to the
 * square the standard uses. Beyond this the `tan` term runs to infinity and a
 * pin lands at `-Infinity` pixels, which renders as nothing and debugs as
 * nothing.
 */
export const MAX_LATITUDE = 85.051_128_78;

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 18;

/** World coordinates: `[0, 256·2^zoom)` on each axis, north-west origin. */
function worldSize(zoom: number): number {
  return TILE * 2 ** zoom;
}

export function clampLatitude(latitude: number): number {
  return Math.min(Math.max(latitude, -MAX_LATITUDE), MAX_LATITUDE);
}

export function clampZoom(zoom: number): number {
  return Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM);
}

/** Longitude → world x, latitude → world y. The projection itself. */
export function toWorld(point: Coordinates, zoom: number): PixelPoint {
  const size = worldSize(zoom);
  const latitude = (clampLatitude(point.latitude) * Math.PI) / 180;

  return {
    x: ((point.longitude + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(latitude) + 1 / Math.cos(latitude)) / Math.PI) / 2) * size,
  };
}

/** The inverse. Used by drag-to-pan, which works in pixels and reports degrees. */
export function fromWorld(point: PixelPoint, zoom: number): Coordinates {
  const size = worldSize(zoom);
  const n = Math.PI - 2 * Math.PI * (point.y / size);

  return {
    longitude: (point.x / size) * 360 - 180,
    latitude: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))),
  };
}

/** Where a coordinate sits inside the pane, in CSS pixels from its top-left. */
export function project(point: Coordinates, viewport: Viewport): PixelPoint {
  const world = toWorld(point, viewport.zoom);
  const centre = toWorld(viewport.centre, viewport.zoom);

  return {
    x: world.x - centre.x + viewport.width / 2,
    y: world.y - centre.y + viewport.height / 2,
  };
}

/** The inverse: a click at `(x, y)` in the pane is which coordinate. */
export function unproject(pixel: PixelPoint, viewport: Viewport): Coordinates {
  const centre = toWorld(viewport.centre, viewport.zoom);

  return fromWorld(
    {
      x: centre.x + pixel.x - viewport.width / 2,
      y: centre.y + pixel.y - viewport.height / 2,
    },
    viewport.zoom,
  );
}

/**
 * The viewport's edges, as the `bounds` filter `SearchQuery` takes.
 *
 * This is what "Search this area" sends. `MapBoundsSchema` refines that south
 * is at or below north, which holds by construction here because y increases
 * southwards — stated rather than assumed, because it is the one thing that
 * would make every map search a 400.
 */
export function viewportBounds(viewport: Viewport): MapBounds {
  const northWest = unproject({ x: 0, y: 0 }, viewport);
  const southEast = unproject({ x: viewport.width, y: viewport.height }, viewport);

  return {
    north: clampLatitude(northWest.latitude),
    south: clampLatitude(southEast.latitude),
    // Clamped rather than wrapped: a viewport that crosses the antimeridian is
    // a real thing and `MapBoundsSchema` cannot express it, so the search is
    // narrowed to what can be asked for rather than being rejected outright.
    east: Math.min(southEast.longitude, 180),
    west: Math.max(northWest.longitude, -180),
  };
}

/**
 * A viewport that contains every point, with room around the edges.
 *
 * The initial view of a result list: it frames the results rather than starting
 * at a fixed zoom over a city the results are not in. One point yields
 * {@link SINGLE_RESULT_ZOOM} rather than an infinite zoom, which is what the
 * arithmetic would otherwise give for a bounding box of zero size.
 */
export function fitBounds(
  points: readonly Coordinates[],
  size: { readonly width: number; readonly height: number },
  padding = 48,
): { centre: Coordinates; zoom: number } {
  if (points.length === 0) return { centre: NULL_ISLAND_FALLBACK, zoom: MIN_ZOOM };

  const latitudes = points.map((point) => clampLatitude(point.latitude));
  const longitudes = points.map((point) => point.longitude);

  const north = Math.max(...latitudes);
  const south = Math.min(...latitudes);
  const east = Math.max(...longitudes);
  const west = Math.min(...longitudes);

  const centre = { latitude: (north + south) / 2, longitude: (east + west) / 2 };
  if (north === south && east === west) return { centre, zoom: SINGLE_RESULT_ZOOM };

  const usableWidth = Math.max(size.width - padding * 2, 1);
  const usableHeight = Math.max(size.height - padding * 2, 1);

  /*
   * Solve for the zoom at which the bounding box fits, rather than stepping
   * down from MAX_ZOOM. `toWorld` at zoom 0 gives the box's size in world
   * pixels at that zoom; each zoom level doubles it, so the answer is a log.
   */
  const topLeft = toWorld({ latitude: north, longitude: west }, 0);
  const bottomRight = toWorld({ latitude: south, longitude: east }, 0);

  const spanX = Math.max(Math.abs(bottomRight.x - topLeft.x), 1e-9);
  const spanY = Math.max(Math.abs(bottomRight.y - topLeft.y), 1e-9);

  const zoom = Math.min(Math.log2(usableWidth / spanX), Math.log2(usableHeight / spanY));

  return { centre, zoom: clampZoom(Math.floor(zoom)) };
}

/** Close enough to read a street name, for a result list with one pin in it. */
export const SINGLE_RESULT_ZOOM = 14;

/**
 * Where an empty map points.
 *
 * `(0, 0)` — deliberately not a city. A map that defaults to one place makes a
 * claim about where the visitor is, and `validateBusinessCoordinates` already
 * treats Null Island as the recognisable "no location" value.
 */
export const NULL_ISLAND_FALLBACK: Coordinates = { latitude: 0, longitude: 0 };

/**
 * Metres per pixel at this viewport's centre — the scale bar.
 *
 * Mercator distorts with latitude, so a scale bar computed at the equator would
 * be wrong by a factor of two over northern Europe. The `cos(latitude)` term is
 * that correction, and without it the bar is confidently incorrect.
 */
export function metresPerPixel(viewport: Viewport): number {
  const EQUATORIAL_CIRCUMFERENCE_M = 40_075_016.686;
  const latitude = (clampLatitude(viewport.centre.latitude) * Math.PI) / 180;

  return (EQUATORIAL_CIRCUMFERENCE_M * Math.cos(latitude)) / worldSize(viewport.zoom);
}
