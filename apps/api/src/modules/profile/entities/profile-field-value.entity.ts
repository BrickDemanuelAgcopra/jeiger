/**
 * `profile_field_values` — one answer to one catalogue field (PDD §5.2,
 * `PROF-2`, `PROF-3`).
 *
 * PDD §5.2 writes it as `profile_field_values(user_id, field_id, value_json,
 * visibility)` and this is exactly that, plus timestamps. Three things about
 * the shape are decisions rather than transcription:
 *
 * **The primary key is `(user_id, field_id)`, not a surrogate.** One answer per
 * field per person is the whole model — "my interests" is one row holding a
 * list, not one row per interest — so the database says so. It also makes the
 * write an upsert with no read first, and makes a concurrent double-save
 * resolve to one row rather than two that disagree.
 *
 * **The reference is `field_id`, not the key.** PDD §5.2 says so, and it is
 * right: an administrator may relabel a field or change its options, and the
 * answers follow. What they may *not* change is `key` or `type` — those are
 * catalogue entries in `@jeiger/contracts` — which is why the key can be used
 * on the wire while the id is used in the table.
 *
 * **`visibility` is per answer, and it is the `PROF-5` field-level privacy.**
 * It starts at the field's catalogued `visibilityDefault` — `hidden` for all
 * four sensitive fields — and the owner moves it. The other privacy settings,
 * which are about the profile rather than about one answer, are
 * `profiles.privacy_json`.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { ProfileFieldValue, ProfileFieldVisibility } from '@jeiger/contracts';

@Entity({ name: 'profile_field_values' })
// The preview reads one person's whole answer set; the completion engine reads
// it again. Both are covered by the primary key's leading column, so the only
// index worth adding is the reverse — "who answered this field", which is what
// P21's indexer and P65's candidate query will ask.
@Index('profile_field_values_field_idx', ['fieldId'])
export class ProfileFieldValueRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @PrimaryColumn({ name: 'field_id', type: 'uuid' })
  fieldId!: string;

  /** Shaped by the field's type — validated by `validateProfileFieldValue`. */
  @Column({ name: 'value_json', type: 'jsonb' })
  value!: ProfileFieldValue;

  @Column({ type: 'text' })
  visibility!: ProfileFieldVisibility;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
