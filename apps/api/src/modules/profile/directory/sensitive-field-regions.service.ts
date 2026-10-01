/**
 * `SENSITIVE_FIELD_REGIONS` — the catalogue's own region rule, asked of the
 * four sensitive fields (P100d; see the port).
 *
 * `ProfileFieldService.forCountry` already omits a field a country hides, so
 * the answer is that list filtered to the sensitive keys: one rule, one reader.
 */

import { Injectable } from '@nestjs/common';
import { isSensitiveProfileField, type SensitiveProfileFieldKey } from '@jeiger/contracts';

import { ProfileFieldService } from '../fields/profile-field.service.js';
import type { SensitiveFieldRegionLookup } from './sensitive-field-regions.port.js';

@Injectable()
export class SensitiveFieldRegionsService implements SensitiveFieldRegionLookup {
  constructor(private readonly fields: ProfileFieldService) {}

  async offeredIn(country: string | undefined): Promise<ReadonlySet<SensitiveProfileFieldKey>> {
    const offered = await this.fields.forCountry(country);
    return new Set(
      offered
        .map((field) => field.key)
        .filter((key): key is SensitiveProfileFieldKey => isSensitiveProfileField(key)),
    );
  }
}
