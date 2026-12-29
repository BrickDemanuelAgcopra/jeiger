/**
 * The brand page's point to measure from (TASK-336 · `ADS-5`).
 *
 * The page keeps the visitor's point in its own address (`?lat=&lon=`, the
 * search page's names) so a reload and the back button keep the order. Pure:
 * what is not a pair of numbers on the globe is no point at all.
 */

export function originOf(
  lat: string | string[] | undefined,
  lon: string | string[] | undefined,
): { latitude: number; longitude: number } | null {
  if (typeof lat !== 'string' || typeof lon !== 'string') return null;
  if (lat.trim() === '' || lon.trim() === '') return null;
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

/** A distance in kilometres, to one decimal under ten and whole above. */
export function kilometresOf(metres: number): number {
  const km = metres / 1000;
  return km < 10 ? Math.round(km * 10) / 10 : Math.round(km);
}
