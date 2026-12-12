/**
 * A venue's courts, tables and rooms, and the spaces they share — TASK-241a/b
 * (`RST-5`; PRD §12 q1348, ADR-180 §1).
 *
 * TASK-240 let a venue say "Pickleball court × 4". This makes the four courts
 * rows a booking can hold and a calendar can show:
 *
 * - **Units follow the offer.** While a venue has laid nothing out, an offer of
 *   N units is N units, each on its own single-cell space, labelled "Court 1…N";
 *   raising N adds units, lowering it retires the last ones, dropping the type
 *   retires them all. That runs in the offer write's own transaction
 *   (`syncWithOffers`), and once on the first read of a venue whose offers were
 *   saved before this release (`ensure`).
 * - **A layout is the venue's own (TASK-241b).** `replaceLayout` writes spaces
 *   and units whole: one gym of four cells as a full court, two halves and four
 *   pickleball courts. Each offered type's unit count then becomes its number of
 *   active units, so the offer and the layout never disagree.
 * - **Units are retired, never deleted**: a booking that held one still names it.
 *
 * Every write takes the business's `business_venue_types` advisory lock, the
 * one TASK-240's offer write takes, so an offer and a layout cannot interleave.
 *
 * The restaurant module reads units through `unitsOf` (with each space's
 * `cellBase`, which keys a cell in its exclusion constraint) and never these
 * tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  defaultVenueUnitLabel,
  venueBookingModelOf,
  VenueLayoutWriteSchema,
  VenueUnitAdjacencySchema,
  type VenueBookingModel,
  type VenueUnitAdjacency,
  type FieldError,
  type VenueLayout,
  type VenueLayoutWrite,
  type VenueUnitDetails,
  type VenueUnitStatus,
} from '@jeiger/contracts';
import { DataSource, In, type EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { VenueTypeService } from '../../taxonomy/venue-types/venue-type.service.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessVenueTypeRow } from './business-venue-type.entity.js';
import { VenueRejectedError } from './venue-rejected.error.js';
import { VenueSpaceRow, VenueUnitRow } from './venue-unit.entity.js';

/** A unit as the booking side needs it: its cells and how they are keyed. */
export interface VenueUnitFacts {
  readonly id: string;
  readonly venueTypeId: string;
  readonly spaceId: string;
  /** `cell_base` of its space: a cell's key is `cellBase * 64 + cell`. */
  readonly cellBase: number;
  readonly label: string;
  readonly cells: readonly number[];
  readonly status: VenueUnitStatus;
  readonly position: number;
}

/** TASK-243b: how a venue allocates one type's units (`VenueUnitsService.laneRules`). */
export interface VenueLaneRules {
  readonly turnaroundMinutes: number;
  readonly maxPerUnit: number | null;
  readonly adjacency: VenueUnitAdjacency;
  /** TASK-243a: a `places` type (golf) is never allocated units exclusively. */
  readonly bookingModel: VenueBookingModel;
}

/** The rules of a venue that states none: the behaviour before TASK-243b. */
export const DEFAULT_VENUE_LANE_RULES: VenueLaneRules = {
  turnaroundMinutes: 0,
  maxPerUnit: null,
  adjacency: 'none',
  bookingModel: 'exclusive',
};

/** A layout whose parts do not fit the venue: one field error per problem. */
export class VenueLayoutProblemsError extends Error {
  constructor(readonly fieldErrors: FieldError[]) {
    super('The layout is not valid.');
    this.name = 'VenueLayoutProblemsError';
  }
}

/** The advisory lock key TASK-240's offer write takes. */
export function venueOffersLockKey(businessId: string): string {
  return `business_venue_types:${businessId}`;
}

@Injectable()
export class VenueUnitsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly types: VenueTypeService,
    private readonly flags: FlagsService,
    private readonly audit: AuditService,
    private readonly events: BusinessEvents,
  ) {}

  /*
   * ------------------------------------------------------------------ reads
   */

  /** The venue's spaces and units, creating units for offers saved before they existed. */
  async layout(businessId: string): Promise<VenueLayout> {
    await this.ensure(businessId);
    return this.read(businessId);
  }

  /** TASK-285: what each described unit says about itself, by unit id. */
  async detailsOf(businessId: string): Promise<Map<string, VenueUnitDetails>> {
    const rows = await this.dataSource.query<
      {
        unit_id: string;
        sports: string[];
        indoor: boolean | null;
        tier: VenueUnitDetails['tier'];
        surface: string | null;
      }[]
    >(
      `SELECT unit_id, sports, indoor, tier, surface FROM venue_unit_details WHERE business_id = $1`,
      [businessId],
    );
    return new Map(
      rows.map((row) => [
        row.unit_id,
        { sports: [...row.sports], indoor: row.indoor, tier: row.tier, surface: row.surface },
      ]),
    );
  }

  /**
   * TASK-285: describe one active unit — its sports, indoor or not, VIP or
   * regular, its surface. `undefined` when the unit is not the venue's.
   */
  async setDetails(
    businessId: string,
    unitId: string,
    details: VenueUnitDetails,
    actorId: string | null,
  ): Promise<VenueUnitDetails | undefined> {
    const owned = await this.dataSource.query<{ id: string }[]>(
      `SELECT id FROM venue_units WHERE id = $1 AND business_id = $2 AND status = 'active'`,
      [unitId, businessId],
    );
    if (owned.length === 0) return undefined;
    const sports = [...new Set(details.sports.map((sport) => sport.trim()).filter(Boolean))];
    const surface =
      details.surface === null || details.surface.trim() === '' ? null : details.surface.trim();
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO venue_unit_details (unit_id, business_id, sports, indoor, tier, surface, updated_at)
         VALUES ($1, $2, $3::text[], $4, $5, $6, now())
         ON CONFLICT (unit_id) DO UPDATE
           SET sports = EXCLUDED.sports, indoor = EXCLUDED.indoor, tier = EXCLUDED.tier,
               surface = EXCLUDED.surface, updated_at = now()`,
        [unitId, businessId, sports, details.indoor, details.tier, surface],
      );
      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.venueLayoutSet,
          entityType: BUSINESS_ENTITY_TYPES.business,
          entityId: businessId,
          before: null,
          after: { unitId, sports, indoor: details.indoor, tier: details.tier, surface },
        },
        manager,
      );
    });
    await this.events.updated({ businessId, change: 'venue', actorId });
    return { sports, indoor: details.indoor, tier: details.tier, surface };
  }

  /** Every unit of the venue (optionally of one type), active first, with its space's key. */
  async unitsOf(businessId: string, venueTypeId?: string): Promise<VenueUnitFacts[]> {
    await this.ensure(businessId);
    return this.facts(businessId, venueTypeId);
  }

  /**
   * TASK-243b (`RST-6`, ADR-181 §1): how this venue allocates units of one
   * type — the offer's turnaround, people per unit and adjacency — and the
   * type's booking model (TASK-243a). A type the venue does not offer reads
   * as the old behaviour.
   */
  async laneRules(businessId: string, venueTypeId: string): Promise<VenueLaneRules> {
    const [rows, type] = await Promise.all([
      this.dataSource.query<
        { turnaround_minutes: number; max_per_unit: number | null; adjacency: string }[]
      >(
        `SELECT turnaround_minutes, max_per_unit, adjacency
           FROM business_venue_types
          WHERE business_id = $1 AND venue_type_id = $2`,
        [businessId, venueTypeId],
      ),
      this.types.get(venueTypeId),
    ]);
    const row = rows[0];
    const adjacency = VenueUnitAdjacencySchema.safeParse(row?.adjacency);
    return {
      turnaroundMinutes: row === undefined ? 0 : Number(row.turnaround_minutes),
      maxPerUnit: row?.max_per_unit == null ? null : Number(row.max_per_unit),
      adjacency: adjacency.success ? adjacency.data : 'none',
      bookingModel: type === undefined ? 'exclusive' : venueBookingModelOf(type),
    };
  }

  /*
   * ------------------------------------------------- units follow the offer
   */

  /**
   * Make the units agree with the offers, inside the caller's transaction (which
   * holds the offers lock). Adds a single-cell space per missing unit, retires
   * the surplus (last first) and every unit of a type no longer offered.
   */
  async syncWithOffers(
    businessId: string,
    offers: readonly { readonly venueTypeId: string; readonly units: number }[],
    manager: EntityManager,
  ): Promise<void> {
    const unitRepo = manager.getRepository(VenueUnitRow);
    const spaceRepo = manager.getRepository(VenueSpaceRow);
    const units = await unitRepo.find({ where: { businessId }, order: { position: 'ASC' } });
    const types = await this.types.getMany(offers.map((offer) => offer.venueTypeId));
    const wanted = new Map(offers.map((offer) => [offer.venueTypeId, offer.units]));

    const retire: string[] = [];
    let nextPosition = units.reduce((max, unit) => Math.max(max, unit.position + 1), 0);

    for (const unit of units) {
      if (unit.status === 'active' && !wanted.has(unit.venueTypeId)) retire.push(unit.id);
    }
    for (const [venueTypeId, count] of wanted) {
      const ofType = units.filter((unit) => unit.venueTypeId === venueTypeId);
      const active = ofType.filter((unit) => unit.status === 'active');
      if (active.length > count) {
        retire.push(...active.slice(count).map((unit) => unit.id));
        continue;
      }
      const noun = types.get(venueTypeId)?.unitNoun ?? 'unit';
      const labels = new Set(ofType.map((unit) => unit.label));
      let ordinal = 1;
      for (let added = active.length; added < count; added += 1) {
        while (labels.has(defaultVenueUnitLabel(noun, ordinal))) ordinal += 1;
        const label = defaultVenueUnitLabel(noun, ordinal);
        labels.add(label);
        // oxlint-disable-next-line no-await-in-loop -- one space per unit, few units
        const space = await spaceRepo.save(
          spaceRepo.create({ businessId, name: label, cells: 1, position: nextPosition }),
        );
        // oxlint-disable-next-line no-await-in-loop -- as above
        await unitRepo.insert({
          businessId,
          venueTypeId,
          spaceId: space.id,
          label,
          cells: [1],
          status: 'active',
          position: nextPosition,
        });
        nextPosition += 1;
      }
    }
    if (retire.length > 0) {
      await unitRepo.update({ id: In(retire) }, { status: 'retired' });
    }
  }

  /**
   * Create the units of offers saved before units existed, once. Cheap when they
   * agree (one read); otherwise one locked write. Runs only with `venue_units` on.
   */
  async ensure(businessId: string): Promise<void> {
    if (!(await this.flags.isOn('venue_units'))) return;
    const [offers, units] = await Promise.all([
      this.dataSource.getRepository(BusinessVenueTypeRow).find({ where: { businessId } }),
      this.dataSource.getRepository(VenueUnitRow).find({ where: { businessId } }),
    ]);
    if (agrees(offers, units)) return;
    await this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        venueOffersLockKey(businessId),
      ]);
      const fresh = await manager
        .getRepository(BusinessVenueTypeRow)
        .find({ where: { businessId } });
      await this.syncWithOffers(businessId, fresh, manager);
    });
  }

  /*
   * ------------------------------------------------- the layout (TASK-241b)
   */

  /** Replace the venue's spaces and units. Gated by `venue_shared_space`. */
  async replaceLayout(
    businessId: string,
    input: VenueLayoutWrite,
    actorId: string | null,
  ): Promise<VenueLayout> {
    if (!(await this.flags.isOn('venue_shared_space'))) {
      throw new VenueRejectedError('invalid', 'Shared spaces are not available yet.');
    }
    const parsed = VenueLayoutWriteSchema.safeParse(input);
    if (!parsed.success) {
      throw new VenueLayoutProblemsError(
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: 'invalid',
          message: issue.message,
        })),
      );
    }
    const body = parsed.data;

    await this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        venueOffersLockKey(businessId),
      ]);
      const offers = await manager
        .getRepository(BusinessVenueTypeRow)
        .find({ where: { businessId } });
      const spaceRepo = manager.getRepository(VenueSpaceRow);
      const unitRepo = manager.getRepository(VenueUnitRow);
      const spaces = await spaceRepo.find({ where: { businessId } });
      const units = await unitRepo.find({ where: { businessId } });

      const problems = layoutAgainstVenue(body, {
        offered: new Set(offers.map((offer) => offer.venueTypeId)),
        spaceIds: new Set(spaces.map((space) => space.id)),
        unitIds: new Set(units.map((unit) => unit.id)),
      });
      if (problems.length > 0) throw new VenueLayoutProblemsError(problems);

      const spaceIdByRef = new Map<string, string>();
      for (const [position, space] of body.spaces.entries()) {
        if (space.id !== null) {
          // oxlint-disable-next-line no-await-in-loop -- a layout is a few spaces
          await spaceRepo.update(
            { id: space.id, businessId },
            { name: space.name, cells: space.cells, position },
          );
          spaceIdByRef.set(space.ref, space.id);
        } else {
          // oxlint-disable-next-line no-await-in-loop -- as above
          const created = await spaceRepo.save(
            spaceRepo.create({ businessId, name: space.name, cells: space.cells, position }),
          );
          spaceIdByRef.set(space.ref, created.id);
        }
      }

      const kept = new Set<string>();
      for (const [position, unit] of body.units.entries()) {
        const row = {
          venueTypeId: unit.venueTypeId,
          spaceId: spaceIdByRef.get(unit.spaceRef) ?? '',
          label: unit.label,
          cells: unit.cells.toSorted((a, b) => a - b),
          status: 'active' as const,
          position,
        };
        if (unit.id !== null) {
          kept.add(unit.id);
          // oxlint-disable-next-line no-await-in-loop -- a layout is a few hundred units at most
          await unitRepo.update({ id: unit.id, businessId }, row);
        } else {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await unitRepo.insert({ businessId, ...row });
        }
      }
      const retire = units
        .filter((unit) => unit.status === 'active' && !kept.has(unit.id))
        .map((unit) => unit.id);
      if (retire.length > 0) await unitRepo.update({ id: In(retire) }, { status: 'retired' });

      // A space no unit (active or retired) stands on is dropped; one a retired
      // unit names is kept, so the unit's history still resolves.
      await manager.query(
        `DELETE FROM venue_spaces s
          WHERE s.business_id = $1
            AND NOT EXISTS (SELECT 1 FROM venue_units u WHERE u.space_id = s.id)`,
        [businessId],
      );

      // The offer's count follows the layout.
      const counts = new Map<string, number>();
      for (const unit of body.units) {
        counts.set(unit.venueTypeId, (counts.get(unit.venueTypeId) ?? 0) + 1);
      }
      for (const offer of offers) {
        const count = counts.get(offer.venueTypeId) ?? 0;
        if (count !== offer.units) {
          // oxlint-disable-next-line no-await-in-loop -- one row per offered type
          await manager
            .getRepository(BusinessVenueTypeRow)
            .update({ businessId, venueTypeId: offer.venueTypeId }, { units: count });
        }
      }

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.venueLayoutSet,
          entityType: BUSINESS_ENTITY_TYPES.business,
          entityId: businessId,
          before: {
            spaces: spaces.length,
            units: units.filter((u) => u.status === 'active').length,
          },
          after: { spaces: body.spaces.length, units: body.units.length },
        },
        manager,
      );
    });

    await this.events.updated({ businessId, change: 'venue', actorId });
    return this.read(businessId);
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private async read(businessId: string): Promise<VenueLayout> {
    const [spaces, units, details] = await Promise.all([
      this.dataSource
        .getRepository(VenueSpaceRow)
        .find({ where: { businessId }, order: { position: 'ASC', createdAt: 'ASC' } }),
      this.dataSource
        .getRepository(VenueUnitRow)
        .find({ where: { businessId }, order: { position: 'ASC', createdAt: 'ASC' } }),
      this.detailsOf(businessId),
    ]);
    return {
      spaces: spaces.map((space) => ({
        id: space.id,
        name: space.name,
        cells: space.cells,
        position: space.position,
      })),
      units: sortUnits(units).map((unit) => {
        const view = {
          id: unit.id,
          venueTypeId: unit.venueTypeId,
          spaceId: unit.spaceId,
          label: unit.label,
          cells: [...unit.cells],
          status: unit.status,
          position: unit.position,
        };
        // TASK-285: only a described unit carries it, so older readers see the old shape.
        const described = details.get(unit.id);
        return described === undefined ? view : Object.assign(view, { details: described });
      }),
    };
  }

  private async facts(businessId: string, venueTypeId?: string): Promise<VenueUnitFacts[]> {
    const rows = await this.dataSource.query<
      {
        id: string;
        venue_type_id: string;
        space_id: string;
        cell_base: string;
        label: string;
        cells: number[];
        status: VenueUnitStatus;
        position: number;
      }[]
    >(
      `SELECT u.id, u.venue_type_id, u.space_id, s.cell_base, u.label, u.cells, u.status, u.position
         FROM venue_units u
         JOIN venue_spaces s ON s.id = u.space_id
        WHERE u.business_id = $1
          AND ($2::uuid IS NULL OR u.venue_type_id = $2::uuid)
        ORDER BY (u.status = 'active') DESC, u.position, u.created_at`,
      [businessId, venueTypeId ?? null],
    );
    return rows.map((row) => ({
      id: row.id,
      venueTypeId: row.venue_type_id,
      spaceId: row.space_id,
      cellBase: Number(row.cell_base),
      label: row.label,
      cells: row.cells.map(Number),
      status: row.status,
      position: Number(row.position),
    }));
  }
}

/** Do the active units match the offers type by type? */
function agrees(
  offers: readonly { venueTypeId: string; units: number }[],
  units: readonly { venueTypeId: string; status: VenueUnitStatus }[],
): boolean {
  const active = new Map<string, number>();
  for (const unit of units) {
    if (unit.status === 'active')
      active.set(unit.venueTypeId, (active.get(unit.venueTypeId) ?? 0) + 1);
  }
  if (active.size !== offers.length) return false;
  return offers.every((offer) => active.get(offer.venueTypeId) === offer.units);
}

function sortUnits<U extends { status: VenueUnitStatus; position: number }>(units: U[]): U[] {
  return units.toSorted(
    (a, b) =>
      Number(b.status === 'active') - Number(a.status === 'active') || a.position - b.position,
  );
}

/** What only the venue's own rows can refuse in a layout. */
function layoutAgainstVenue(
  body: VenueLayoutWrite,
  venue: {
    readonly offered: ReadonlySet<string>;
    readonly spaceIds: ReadonlySet<string>;
    readonly unitIds: ReadonlySet<string>;
  },
): FieldError[] {
  const problems: FieldError[] = [];
  body.spaces.forEach((space, index) => {
    if (space.id !== null && !venue.spaceIds.has(space.id)) {
      problems.push({
        path: `spaces.${index}.id`,
        code: 'not_found',
        message: 'No such space here.',
      });
    }
  });
  const covered = new Set<string>();
  body.units.forEach((unit, index) => {
    if (unit.id !== null && !venue.unitIds.has(unit.id)) {
      problems.push({
        path: `units.${index}.id`,
        code: 'not_found',
        message: 'No such unit here.',
      });
    }
    if (!venue.offered.has(unit.venueTypeId)) {
      problems.push({
        path: `units.${index}.venueTypeId`,
        code: 'not_offered',
        message: 'Offer this venue type first.',
      });
    }
    covered.add(unit.venueTypeId);
  });
  for (const typeId of venue.offered) {
    if (!covered.has(typeId)) {
      problems.push({
        path: 'units',
        code: 'required',
        message: 'Every venue type the listing offers needs at least one unit.',
      });
      break;
    }
  }
  return problems;
}
