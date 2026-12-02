/**
 * Which listings are venues, and which kind — TASK-251 (`HOME-3`, `EVT-23`;
 * PRD §12 q1479), shared by the masonry card and the product page (TASK-251b).
 *
 * A listing is a `hospitality` venue (Host a Party) or a `sport` one (also Get
 * a Friendly Game Going) when one of its categories, or an ancestor of one, is
 * named in `event.occasion_category_kinds`, or when it offers an active venue
 * type of that kind. Sport wins (`venueKindOf`). Never a branch per category:
 * the map is a config row and the types are the admin registry.
 *
 * One read per call for the categories and offers (both this module's tables),
 * one ancestor read per distinct category, one venue-type read. A failed read
 * leaves the listing unmarked rather than failing the page it serves: without a
 * kind the card simply offers the two Create Event children it always had.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { venueKindOf, venueKindsFromSlugs, type VenueKind } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { VenueTypeService } from '../../taxonomy/venue-types/venue-type.service.js';

@Injectable()
export class VenueKindService {
  private readonly logger = new Logger(VenueKindService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly categories: CategoryService,
    private readonly types: VenueTypeService,
    private readonly config: ConfigStore,
  ) {}

  /** Each of `businessIds` that is a venue, with its kind; the rest are absent. */
  async kindsFor(businessIds: readonly string[], region?: string): Promise<Map<string, VenueKind>> {
    const out = new Map<string, VenueKind>();
    const ids = [...new Set(businessIds)];
    if (ids.length === 0) return out;
    try {
      const [map, rows] = await Promise.all([
        this.config.get(
          'event.occasion_category_kinds',
          region === undefined ? undefined : { region },
        ),
        this.dataSource.query<
          { business_id: string; category_ids: string[] | null; type_ids: string[] | null }[]
        >(
          `SELECT b.id AS business_id,
                  ARRAY(SELECT bc.category_id::text FROM business_categories bc
                         WHERE bc.business_id = b.id) AS category_ids,
                  ARRAY(SELECT o.venue_type_id::text FROM business_venue_types o
                         WHERE o.business_id = b.id) AS type_ids
             FROM businesses b
            WHERE b.id = ANY($1::uuid[])`,
          [ids],
        ),
      ]);

      const categoryIds = [...new Set(rows.flatMap((row) => row.category_ids ?? []))];
      const typeIds = [...new Set(rows.flatMap((row) => row.type_ids ?? []))];
      const [paths, types] = await Promise.all([
        Promise.all(
          categoryIds.map(
            async (id) =>
              [id, (await this.categories.ancestors(id)).map((node) => node.slug)] as const,
          ),
        ),
        typeIds.length === 0 ? Promise.resolve(new Map()) : this.types.getMany(typeIds),
      ]);
      const slugsOf = new Map(paths);

      for (const row of rows) {
        const slugs = (row.category_ids ?? []).flatMap((id) => slugsOf.get(id) ?? []);
        const kinds: VenueKind[] = venueKindsFromSlugs(slugs, map);
        for (const typeId of row.type_ids ?? []) {
          const type = types.get(typeId);
          if (type?.status === 'active') kinds.push(type.kind);
        }
        const kind = venueKindOf(kinds);
        if (kind !== null) out.set(row.business_id, kind);
      }
    } catch (error) {
      this.logger.warn(`Venue kinds unreadable: ${String(error)}`);
    }
    return out;
  }

  /** One listing's kind, or `null`. */
  async kindOf(businessId: string, region?: string): Promise<VenueKind | null> {
    return (await this.kindsFor([businessId], region)).get(businessId) ?? null;
  }
}
