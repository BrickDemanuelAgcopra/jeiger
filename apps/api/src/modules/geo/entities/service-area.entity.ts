/**
 * `service_areas` — feature map §4's "Service areas", the Business/Organizer
 * half of the radius row.
 *
 * Where a business will actually travel, expressed as **exactly one** of three
 * shapes: a named location ("all of Brooklyn"), a centre with a radius ("30km
 * around the shop") or an uploaded boundary. A CHECK constraint enforces the
 * exclusivity, because "which of the two wins" is a question nobody meant to
 * ask.
 *
 * `owner_id` carries **no foreign key**. It points at `businesses` (P19),
 * `groups` (P42) or a network (P100) depending on `owner_type`, and a
 * polymorphic reference is not something a database can constrain — the
 * `user_roles.scope_id` precedent. The consequence is the same one: the owning
 * module removes its areas explicitly rather than relying on a cascade.
 *
 * As with `locations`, the two geometry columns are declared for schema parity
 * and never read through the ORM.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ServiceAreaOwnerType } from '@jeiger/contracts';

@Entity({ name: 'service_areas' })
@Index('service_areas_owner_idx', ['ownerType', 'ownerId'])
export class ServiceAreaRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'owner_type', type: 'text' })
  ownerType!: ServiceAreaOwnerType;

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId!: string;

  @Column({ type: 'text', nullable: true })
  label!: string | null;

  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId!: string | null;

  @Column({
    type: 'geometry',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
    select: false,
  })
  center!: string | null;

  /** Metres, so the column and `ST_DWithin`'s geography argument agree. */
  @Column({ name: 'radius_m', type: 'integer', nullable: true })
  radiusM!: number | null;

  @Column({
    type: 'geometry',
    spatialFeatureType: 'MultiPolygon',
    srid: 4326,
    nullable: true,
    select: false,
  })
  geom!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
