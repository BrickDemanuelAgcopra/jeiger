/**
 * Feature map §4's "Timezones, currency, language per region" (`GEO-2`).
 *
 * The service `apps/web`'s i18n layer (P28) and every module that has to format
 * a price or a start time asks: given a location, what zone, currency and
 * language apply here?
 *
 * **The chain is location → ancestors → config, and every rung is answered.**
 * A city states a currency, or its country does, or `locale.default_currency`
 * does — resolved at the country's region scope, so `region:DE` gets EUR
 * without a `locations` row saying so. There is no "unknown currency" for a
 * client to handle, which is the point: a screen that cannot render a price is
 * worse than one rendering the platform default.
 *
 * `origins` says which rung answered. That exists because "why is this priced
 * in USD?" is a support question, and the three possible answers — a row on the
 * city, a row on an ancestor, the platform default — need different fixes.
 *
 * **The config fallback is region-scoped by the resolved country**, not by the
 * caller's account. A Berlin event is priced in the currency Germany's rows
 * say, whoever is looking at it; scoping by the viewer would make one event
 * cost two different things.
 */

import { Injectable } from '@nestjs/common';
import type { LocationSummary, RegionSettings, SettingOrigin } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { LocationStore } from '../locations/location.store.js';

/** One resolved field and where it came from. */
interface Resolved<T> {
  readonly value: T;
  readonly origin: SettingOrigin;
}

@Injectable()
export class RegionSettingsService {
  constructor(
    private readonly locations: LocationStore,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Settings for a location, by id.
   *
   * Reads the ancestor chain itself. Callers that already hold one — the
   * resolver, which built it a moment ago — use {@link forPath} instead and
   * save a query.
   */
  async forLocation(locationId: string): Promise<RegionSettings> {
    const path = await this.locations.ancestors(locationId);
    return this.forPath(path);
  }

  /**
   * Settings for an already-resolved chain, **broadest first** —
   * `ResolvedLocation.path`'s order.
   *
   * An empty path is legal and answers the platform defaults with no region
   * scope: it is what a caller nothing could be established about gets, and
   * refusing would leave a logged-out visitor with no locale at all.
   */
  async forPath(path: readonly LocationSummary[]): Promise<RegionSettings> {
    // Narrowest first: a city's own row beats its country's.
    const chain = path.toReversed();
    const rows = await Promise.all(chain.map(async (node) => this.locations.findById(node.id)));

    const country = path.find((node) => node.kind === 'country');
    const region = country?.code ?? undefined;
    const context = region === undefined ? {} : { region };

    const timezone = await this.pick(
      rows.map((row) => row?.timezone ?? null),
      async () => this.config.get('locale.default_timezone', context),
    );
    const currency = await this.pick(
      rows.map((row) => row?.currency ?? null),
      async () => this.config.get('locale.default_currency', context),
    );
    const language = await this.pick(
      rows.map((row) => row?.language ?? null),
      async () => this.config.get('locale.default_language', context),
    );

    return {
      locationId: chain.at(0)?.id ?? null,
      timezone: timezone.value,
      currency: currency.value,
      language: language.value,
      origins: {
        timezone: timezone.origin,
        currency: currency.origin,
        language: language.origin,
      },
    };
  }

  /**
   * The first stated value in the chain, or the configured default.
   *
   * `candidates` is narrowest-first, so index 0 is the location itself and
   * anything after it is an ancestor — which is exactly the `location` /
   * `ancestor` distinction `origins` reports.
   */
  private async pick<T>(
    candidates: readonly (T | null)[],
    fallback: () => Promise<T>,
  ): Promise<Resolved<T>> {
    for (const [index, candidate] of candidates.entries()) {
      if (candidate === null || candidate === undefined) continue;
      return { value: candidate, origin: index === 0 ? 'location' : 'ancestor' };
    }
    return { value: await fallback(), origin: 'default' };
  }
}
