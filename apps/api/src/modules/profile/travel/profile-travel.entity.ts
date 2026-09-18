/** `profile_travel` — a dater's Travel Mode destination (P70 · `GEO-3`). See the migration. */

import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'profile_travel' })
export class ProfileTravelRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'location_id', type: 'uuid' })
  locationId!: string;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt!: Date;
}
