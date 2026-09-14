/**
 * The config scope of an event: its country, so a `region`-scoped rule
 * (`event.online_link_policy`, `event.cancel_cutoff_minutes`) can differ by region.
 *
 * P49 lifted this out of `EventService` so the recurrence, online and calendar
 * services ask the same question the same way. **It fails soft to the global
 * scope**: a location lookup that throws must not make an event unreadable.
 */

import { Injectable } from '@nestjs/common';
import type { ConfigContext } from '@jeiger/contracts';

import { LocationService } from '../../geo/locations/location.service.js';

@Injectable()
export class EventConfigContext {
  constructor(private readonly locations: LocationService) {}

  async forLocation(locationId: string | null): Promise<ConfigContext> {
    if (locationId === null) return {};
    try {
      const ancestors = await this.locations.ancestors(locationId);
      const country = ancestors.find((node) => node.kind === 'country');
      return country?.code == null ? {} : { region: country.code };
    } catch {
      return {};
    }
  }
}
