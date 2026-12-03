/**
 * The IANA zone a listing's pin sits in (TASK-253, `GEO-2`).
 *
 * A listing's clock is its own `timezone` column, else its location's
 * (`HoursService.timezoneOf`). A listing added with a pin and no location —
 * every one while `geo.geocoder_provider` is `none`, and any city the
 * hierarchy has no boundary for — had neither, so its hours and its venue
 * read "Availability not stated" until the owner found the Hours page.
 *
 * `@photostructure/tz-lookup` is a compressed boundary map in the package (no
 * request leaves the process). It is approximate within a few kilometres of a
 * zone border, which is why a location's own zone wins over it and the owner
 * can still change it on the Hours page. It answers an `Etc/GMT±n` zone at
 * sea; those are refused as no answer, because a listing is somewhere.
 */

import tzLookup from '@photostructure/tz-lookup';
import { isSupportedTimezone, type Coordinates } from '@jeiger/contracts';

export function zoneOfPin(point: Coordinates): string | null {
  let zone: string;
  try {
    zone = tzLookup(point.latitude, point.longitude);
  } catch {
    // Out of range or not a number. `assertCoordinates` refuses those first;
    // this is the answer for a caller that did not.
    return null;
  }
  if (zone.startsWith('Etc/')) return null;
  return isSupportedTimezone(zone) ? zone : null;
}
