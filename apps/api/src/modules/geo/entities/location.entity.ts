/**
 * `locations` — `GEO-1`'s "country → state → county → city → neighborhood →
 * postcode with polygons, featured/unsupported locations".
 *
 * **Nothing reads this entity's geometry through TypeORM, and that is
 * deliberate.** `geom` and `centroid` are declared so the entity matches the
 * table — `db:migrate:generate` diffs the two, and a column absent here would
 * be a column a generated migration proposes to drop — but both carry
 * `select: false`, and every spatial read and write goes through
 * `LocationStore`'s explicit SQL instead. Two reasons:
 *
 *  - A `find()` that selected `geom` would emit `ST_AsGeoJSON(geom)` for every
 *    row, which on a country is megabytes of JSON per row on a list endpoint.
 *  - The queries that matter here — `ST_Covers`, `ST_DWithin`,
 *    `ST_GeomFromGeoJSON` — have no ORM expression, so half the module would be
 *    raw SQL anyway. One access path is easier to reason about than two.
 *
 * The table ships empty; the hierarchy arrives from the GeoNames import
 * (`docs/geo/LOCATION_DATASET.md`) or by hand through `/admin/locations`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { LocationKind, LocationOverrides } from '@jeiger/contracts';

@Entity({ name: 'locations' })
@Index('locations_kind_idx', ['kind'])
@Index('locations_parent_idx', ['parentId'])
export class LocationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** One of `LOCATION_KINDS`; a CHECK constraint mirrors the enum. */
  @Column({ type: 'text' })
  kind!: LocationKind;

  /**
   * Null only for a country — the database states that as an equivalence, and
   * a trigger states the other half: a parent is always a *broader* kind.
   */
  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  /** Unique within a parent, with `NULLS NOT DISTINCT` so two roots cannot collide. */
  @Column({ type: 'text' })
  slug!: string;

  /**
   * The tier's natural key: ISO-3166-1 alpha-2, a GeoNames admin code, or the
   * postal code itself. Not unique — GeoNames has `CA` as both Canada and
   * California — so it is indexed with `kind`, never alone.
   */
  @Column({ type: 'text', nullable: true })
  code!: string | null;

  /** See the header: declared for schema parity, never read through the ORM. */
  @Column({
    type: 'geometry',
    spatialFeatureType: 'MultiPolygon',
    srid: 4326,
    nullable: true,
    select: false,
  })
  geom!: string | null;

  @Column({
    type: 'geometry',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
    select: false,
  })
  centroid!: string | null;

  /** IANA identifier. Null means "ask an ancestor" — see `RegionSettingsService`. */
  @Column({ type: 'text', nullable: true })
  timezone!: string | null;

  @Column({ type: 'text', nullable: true })
  currency!: string | null;

  @Column({ type: 'text', nullable: true })
  language!: string | null;

  /** Feature map §4 "featured cities". */
  @Column({ type: 'boolean', default: false })
  featured!: boolean;

  /**
   * Feature map §4 "unsupported locations".
   *
   * The row stays in the hierarchy when this is false — an address still
   * resolves and a report still says where it came from — but no surface offers
   * the place as somewhere to operate. Deleting the row instead would break
   * every reference to it and lose the reason it was excluded.
   */
  @Column({ type: 'boolean', default: true })
  supported!: boolean;

  @Column({ name: 'override_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  overrides!: LocationOverrides;

  /** `geonames:5128581`; what makes the import idempotent. Unique where present. */
  @Column({ name: 'external_ref', type: 'text', nullable: true })
  externalRef!: string | null;

  @Column({ type: 'integer', nullable: true })
  population!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
