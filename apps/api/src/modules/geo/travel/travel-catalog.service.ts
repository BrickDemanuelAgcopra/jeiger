/**
 * The Travel Mode city catalogue — `GEO-3` (P70 · TASK-070; feature map §4
 * "Virtual location manager, city catalog"; ADR-078).
 *
 * Exported, so `modules/profile` can ask "is this a destination?" when a dater
 * sets one and "where is it?" when the dating engine places them there,
 * without reading `travel_cities` or `locations`. Every administrative write
 * is audited in its own transaction.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { Location, TravelCity } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { GEO_AUDIT_ACTIONS, GEO_AUDIT_ENTITY_TYPES } from '../geo.constants.js';
import { LocationNotFoundError, LocationService } from '../locations/location.service.js';
import { TravelCityRow } from './travel-city.entity.js';

/** Only a `city` can be a destination: a country is too wide to place anybody in. */
export class NotACityError extends Error {
  constructor(readonly locationId: string) {
    super(`Location ${locationId} is not a city.`);
    this.name = 'NotACityError';
  }
}

@Injectable()
export class TravelCatalogService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly locations: LocationService,
    private readonly audit: AuditService,
  ) {}

  /** The catalogue, by name. `enabledOnly` is what a dater is offered. */
  async list(enabledOnly: boolean): Promise<TravelCity[]> {
    const rows = await this.dataSource.getRepository(TravelCityRow).find({
      where: enabledOnly ? { enabled: true } : {},
    });
    const cities = await Promise.all(rows.map(async (row) => this.describe(row)));
    return cities
      .filter((city): city is TravelCity => city !== null)
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }

  /** An enabled destination, or `null` — the question a dater's choice is checked against. */
  async offered(locationId: string): Promise<TravelCity | null> {
    const row = await this.dataSource
      .getRepository(TravelCityRow)
      .findOne({ where: { locationId } });
    if (row === null || !row.enabled) return null;
    return this.describe(row);
  }

  async upsert(locationId: string, enabled: boolean, actorId: string): Promise<TravelCity> {
    const location = await this.locations.get(locationId);
    if (location.kind !== 'city') throw new NotACityError(locationId);

    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(TravelCityRow);
      const before = await repository.findOne({ where: { locationId } });
      await repository.upsert({ locationId, enabled, createdBy: before?.createdBy ?? actorId }, [
        'locationId',
      ]);
      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.travelCityUpsert,
          entityType: GEO_AUDIT_ENTITY_TYPES.travelCity,
          entityId: locationId,
          before: before === null ? null : { enabled: before.enabled },
          after: { enabled, name: location.name },
        },
        manager,
      );
      return this.present(location, enabled, await this.countryOf(locationId));
    });
  }

  /** Take a city out of the catalogue. `false` when it was not in it. */
  async remove(locationId: string, actorId: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const result = await manager.getRepository(TravelCityRow).delete({ locationId });
      if ((result.affected ?? 0) === 0) return false;
      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.travelCityDelete,
          entityType: GEO_AUDIT_ENTITY_TYPES.travelCity,
          entityId: locationId,
          before: { inCatalogue: true },
          after: null,
        },
        manager,
      );
      return true;
    });
  }

  private async describe(row: TravelCityRow): Promise<TravelCity | null> {
    try {
      const location = await this.locations.get(row.locationId);
      return this.present(location, row.enabled, await this.countryOf(row.locationId));
    } catch (error) {
      if (error instanceof LocationNotFoundError) return null;
      throw error;
    }
  }

  private async countryOf(locationId: string): Promise<string | null> {
    const path = await this.locations.ancestors(locationId);
    const code = path.find((node) => node.kind === 'country')?.code ?? null;
    return code !== null && /^[A-Za-z]{2}$/u.test(code) ? code.toUpperCase() : null;
  }

  private present(location: Location, enabled: boolean, countryCode: string | null): TravelCity {
    return {
      locationId: location.id,
      name: location.name,
      countryCode,
      centroid: location.centroid,
      enabled,
    };
  }
}
