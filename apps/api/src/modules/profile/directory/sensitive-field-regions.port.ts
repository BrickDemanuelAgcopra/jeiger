/**
 * "Which of the four sensitive profile fields may be collected here?" — P100d's
 * one question of the profile catalogue (`NET-1`; ADR-139).
 *
 * A registration form that asks about ethnicity, orientation, religion or
 * political views is collecting what `SENSITIVE_PROFILE_FIELD_KEYS` names, and
 * TASK-100d's rule is that it is **region-gated where the dating fields are**.
 * Where that is is `profile_fields.region_rules_json`, the profile module's
 * table — so the RSVP module asks this port rather than keeping a second copy of
 * the rule that could disagree with the first.
 *
 * Deliberately narrow: keys in, the offered subset out. A key with no active
 * catalogue row is **not** offered (`resolveProfileFieldForCountry` answers a
 * missing country the same way — closed).
 */

import type { SensitiveProfileFieldKey } from '@jeiger/contracts';

export interface SensitiveFieldRegionLookup {
  /** The sensitive profile fields the catalogue offers a caller in this country. */
  offeredIn(country: string | undefined): Promise<ReadonlySet<SensitiveProfileFieldKey>>;
}

export const SENSITIVE_FIELD_REGIONS = Symbol.for('jeiger:profile:sensitive-field-regions');
