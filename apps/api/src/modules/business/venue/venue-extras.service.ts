/**
 * Priced extras with stock — TASK-243d (`RST-6`, `RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * The owner's half: an offer (`business_venue_types`) lists the extras it sells
 * beside its courts, lanes or tee times — how each is charged, its price in the
 * venue's pricing currency, how many exist — from the dashboard's venue page
 * (`permission.business.edit`). The booking half (what is free over a slot,
 * taking extras with a hold, the payment's lines) lives in `modules/restaurant`
 * and reads the list through `extrasFor`.
 *
 * Behind `venue_extras`, asked here: the routes carry no `@Requires()` (the
 * offer itself was the `venue.book` write, and an extra sells nothing a plan
 * sells).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  VenueExtraChargeSchema,
  type VenueExtra,
  type VenueExtrasView,
  type VenueExtrasWrite,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { FlagsService } from '../../flags/flags.service.js';
import { BusinessStore } from '../business.store.js';
import { VenueRejectedError } from './venue-rejected.error.js';

interface ExtraRow {
  id: string;
  name: string;
  charge: string;
  price_minor: string | number;
  persons_per_item: number | null;
  stock: number | null;
  active: boolean;
}

/** What the booking half needs about one offer's extras. */
export interface VenueExtrasOffer {
  /** The venue's pricing currency; `null` when it states none. */
  readonly currency: string | null;
  /** The active extras, in the owner's order. */
  readonly extras: readonly VenueExtra[];
}

@Injectable()
export class VenueExtrasService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly flags: FlagsService,
  ) {}

  /** The dashboard's read: every extra of the offer, retired ones included. */
  async view(businessId: string, venueTypeId: string): Promise<VenueExtrasView> {
    await this.assertOffer(businessId, venueTypeId);
    const [extras, currency] = await Promise.all([
      this.read(businessId, venueTypeId, false),
      this.currencyOf(businessId),
    ]);
    return { venueTypeId, currency, extras };
  }

  /**
   * Replace the offer's list: an extra named by `id` is edited, one without is
   * added, and one left out is deleted. Bookings keep the terms they copied.
   */
  async put(
    businessId: string,
    venueTypeId: string,
    write: VenueExtrasWrite,
    actorId: string,
  ): Promise<VenueExtrasView> {
    await this.assertOffer(businessId, venueTypeId);
    if (write.extras.some((extra) => extra.priceMinor > 0)) {
      if ((await this.currencyOf(businessId)) === null) {
        throw new VenueRejectedError(
          'invalid',
          'Set the venue’s pricing currency before pricing an extra.',
        );
      }
    }
    await this.dataSource.transaction(async (manager) => {
      const existing = await manager.query<{ id: string }[]>(
        `SELECT id FROM venue_extras WHERE business_id = $1 AND venue_type_id = $2 FOR UPDATE`,
        [businessId, venueTypeId],
      );
      const known = new Set(existing.map((row) => row.id));
      const kept = new Set<string>();
      for (const [position, extra] of write.extras.entries()) {
        const values = [
          extra.name,
          extra.charge,
          extra.priceMinor,
          extra.personsPerItem,
          extra.stock,
          extra.active,
          position,
          actorId,
        ];
        if (extra.id !== undefined) {
          if (!known.has(extra.id)) {
            throw new VenueRejectedError('invalid', 'One of these extras no longer exists.');
          }
          kept.add(extra.id);
          // oxlint-disable-next-line no-await-in-loop -- one row per extra, in one transaction
          await manager.query(
            `UPDATE venue_extras
                SET name = $1, charge = $2, price_minor = $3, persons_per_item = $4, stock = $5,
                    active = $6, position = $7, updated_by = $8, updated_at = now()
              WHERE id = $9`,
            [...values, extra.id],
          );
        } else {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await manager.query(
            `INSERT INTO venue_extras
               (name, charge, price_minor, persons_per_item, stock, active, position, updated_by,
                business_id, venue_type_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [...values, businessId, venueTypeId],
          );
        }
      }
      const gone = [...known].filter((id) => !kept.has(id));
      if (gone.length > 0) {
        await manager.query(`DELETE FROM venue_extras WHERE id = ANY($1::uuid[])`, [gone]);
      }
    });
    return this.view(businessId, venueTypeId);
  }

  /**
   * The active extras an offer sells, or `undefined` when the flag is off or it
   * sells none — a hold then takes no extras, as before TASK-243d.
   */
  async extrasFor(businessId: string, venueTypeId: string): Promise<VenueExtrasOffer | undefined> {
    if (!(await this.flags.isOn('venue_extras'))) return undefined;
    const extras = await this.read(businessId, venueTypeId, true);
    if (extras.length === 0) return undefined;
    return { currency: await this.currencyOf(businessId), extras };
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private async read(
    businessId: string,
    venueTypeId: string,
    activeOnly: boolean,
  ): Promise<VenueExtra[]> {
    const rows = await this.dataSource.query<ExtraRow[]>(
      `SELECT id, name, charge, price_minor, persons_per_item, stock, active
         FROM venue_extras
        WHERE business_id = $1 AND venue_type_id = $2 ${activeOnly ? 'AND active' : ''}
        ORDER BY position, id`,
      [businessId, venueTypeId],
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      charge: VenueExtraChargeSchema.catch('per_item').parse(row.charge),
      priceMinor: Number(row.price_minor),
      personsPerItem: row.persons_per_item === null ? null : Number(row.persons_per_item),
      stock: row.stock === null ? null : Number(row.stock),
      active: row.active,
    }));
  }

  private async currencyOf(businessId: string): Promise<string | null> {
    const business = await this.store.findById(businessId);
    const currency = (business?.venuePricing as { currency?: unknown } | null | undefined)
      ?.currency;
    return typeof currency === 'string' && currency.length === 3 ? currency : null;
  }

  /** Flag on, and the listing offers this type. */
  private async assertOffer(businessId: string, venueTypeId: string): Promise<void> {
    if (!(await this.flags.isOn('venue_extras'))) {
      throw new VenueRejectedError('invalid', 'Extras are not open yet.');
    }
    const offer = await this.dataSource.query<{ venue_type_id: string }[]>(
      `SELECT venue_type_id FROM business_venue_types WHERE business_id = $1 AND venue_type_id = $2`,
      [businessId, venueTypeId],
    );
    if (offer.length === 0) {
      throw new VenueRejectedError('not_found', 'This listing does not offer that venue type.');
    }
  }
}
