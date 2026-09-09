/**
 * `profiles` — PDD §5.2 (`PROF-1`, `PROF-5`, `AUTH-5`).
 *
 * PDD §5.2 writes the row as
 * `profiles(user_id PK, display_name, bio, home_location_id, language,
 * dating_enabled, completion_pct)`. P11 declared `dating_enabled` alone;
 * **P18 · TASK-018 added the other five plus two of its own** — `privacy_json`
 * (`PROF-5`, whose settings PDD §5.2 does not enumerate) and
 * `spotify_connected_at` (`PROF-2`).
 *
 * `completion_pct` is **stored, not computed on read.** It is the one number
 * every profile card and the search index carry, and recomputing it per render
 * would mean reading the whole field set to draw a badge. It is recomputed on
 * every write that could change it, which is what makes it safe to read
 * without the rest of the profile.
 *
 * The dating *extension* is not here: it is `profile_field_values`, one row per
 * answer against P16's catalogue, because `PROF-3` makes the field set an
 * administrator's decision rather than a migration.
 *
 * **`user_id` is the primary key, not a surrogate.** One profile per account,
 * enforced by the database rather than by whichever service happens to insert
 * — which matters because the row is created lazily, on the first Date Mode
 * write, and two concurrent requests would otherwise make two profiles.
 *
 * **There is no `dating_enabled_at`/`dating_disabled_at` pair.** One
 * `dating_changed_at` says when the current state began, which is the only
 * question a settings screen or a support agent asks; the *history* of a toggle
 * is `user.mode_changed` on the event bus and, from P12, the user audit trail —
 * neither of which a mutable column can substitute for.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { DEFAULT_PROFILE_PRIVACY, type ProfilePrivacy } from '@jeiger/contracts';

@Entity({ name: 'profiles' })
export class Profile {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `PROF-1`. Null until the account sets one; the naming rules are config. */
  @Column({ name: 'display_name', type: 'text', nullable: true })
  displayName!: string | null;

  @Column({ type: 'text', nullable: true })
  bio!: string | null;

  /**
   * `PROF-1`'s "primary/home location", a `locations` row (P15).
   *
   * `ON DELETE SET NULL` in the migration rather than `CASCADE`: a city being
   * merged away must not delete the profiles that named it.
   */
  @Column({ name: 'home_location_id', type: 'uuid', nullable: true })
  homeLocationId!: string | null;

  /** A BCP-47 tag. Null falls back to the region's `locale.default_language`. */
  @Column({ type: 'text', nullable: true })
  language!: string | null;

  /** Date Mode (`AUTH-5`). Off until a verified phone lets it be turned on. */
  @Column({ name: 'dating_enabled', type: 'boolean', default: false })
  datingEnabled!: boolean;

  /** `PROF-4`'s percentage, recomputed on every write that could change it. */
  @Column({ name: 'completion_pct', type: 'int', default: 0 })
  completionPct!: number;

  /**
   * `PROF-5`'s privacy settings, as one JSON column.
   *
   * Field-level privacy is *not* here — that is `profile_field_values.
   * visibility`, one value per answer, which is where PDD §5.2 puts it.
   */
  @Column({
    name: 'privacy_json',
    type: 'jsonb',
    default: () => `'${JSON.stringify(DEFAULT_PROFILE_PRIVACY)}'::jsonb`,
  })
  privacy!: ProfilePrivacy;

  /**
   * When the Spotify artist list was last read (`PROF-2`).
   *
   * There is no token column beside it, deliberately: the artists are fetched
   * once at connect time and both tokens are discarded. See
   * `modules/profile/spotify`.
   */
  @Column({ name: 'spotify_connected_at', type: 'timestamptz', nullable: true })
  spotifyConnectedAt!: Date | null;

  /** When the current value of `dating_enabled` was set. Null if never touched. */
  @Column({ name: 'dating_changed_at', type: 'timestamptz', nullable: true })
  datingChangedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
