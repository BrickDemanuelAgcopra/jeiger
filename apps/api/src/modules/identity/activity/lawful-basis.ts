/**
 * "Where lawful" — the gate on location history (`AUTH-8`, PDD §15).
 *
 * PRD `AUTH-8` asks for "login/device/location history **where lawful**" and
 * PDD §15 makes that a per-country flag. This is that flag, read from the
 * region-scoped `privacy.location_history_lawful_basis` row, and it has exactly
 * two properties that matter:
 *
 * **It fails closed.** No country on the request, no row for that country, or a
 * `ConfigStore` that cannot answer at all — every one of those resolves to
 * `false`, and no location is stored. That is the same posture the OTP throttle
 * and the CAPTCHA take, and for a stronger reason than either: the cost of
 * failing open here is not a wasted SMS, it is personal data recorded in a
 * jurisdiction where nobody has established a basis for recording it. The
 * `auth.registration_countries` rule already states the general form — "a caller
 * whose country cannot be determined is treated as not matching".
 *
 * **The decision is recorded on the row.** `lawful_basis` is written whether it
 * is true or false, so a null country with `lawful_basis = false` beside it is
 * "we deliberately did not record this" rather than "the geolocation lookup
 * failed" — two facts that look identical in the data and call for opposite
 * responses when somebody asks why their history is empty.
 *
 * It is a function rather than a service because it is one config read with one
 * fallback, and because the two callers that need it (the writer and the export
 * builder) should be reading the same six lines rather than each other's.
 */

import { Logger } from '@nestjs/common';

import type { ConfigReader } from '../../config/config-store.types.js';

const logger = new Logger('LawfulBasis');

/**
 * May an approximate location be stored for an action taken from this country?
 *
 * @param country ISO-3166-1 alpha-2, or null/undefined when the request did not
 * establish one. Absent is not "unknown, assume yes" — it is a miss.
 */
export async function locationIsLawful(
  config: ConfigReader,
  country: string | null | undefined,
): Promise<boolean> {
  if (country === null || country === undefined || country.length === 0) return false;

  try {
    return await config.get('privacy.location_history_lawful_basis', { region: country });
  } catch (error) {
    // A config store that cannot answer must not become a config store that
    // says yes. One line at `error` because this is an outage, not a policy.
    logger.error(
      `could not resolve the lawful basis for location history in ${country}; ` +
        `treating it as absent: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    return false;
  }
}
