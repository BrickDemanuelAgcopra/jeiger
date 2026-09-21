/**
 * `media` — one photo or one video, whatever it hangs off (`MED-1`).
 *
 * The columns the P17 prompt names, plus four the pipeline cannot work without:
 *
 *  - **`original_key`** — the private object the variants were derived from.
 *    Kept because a moderation appeal argues about the upload, not about a
 *    re-encode of it. P17 also expected P85's detectors to read it; they do
 *    **not**, and that is now a rule rather than an accident — the original
 *    still carries the EXIF the pipeline strips, so what a detector is shown
 *    is a derived variant (ADR-098, ADR-099).
 *  - **`content_hash`** — sha-256 of those bytes. What lets the rules-only pass
 *    refuse a re-upload of something already rejected, without storing the
 *    rejected file forever.
 *  - **`uploaded_by`** — who is answerable for the item, which is not the same
 *    as `owner_id`: a business page's photos are owned by the business and
 *    uploaded by a member of its team.
 *  - **`view_count`** — the only engagement signal this module has, and
 *    therefore what feature map §17's "popular photos" ranks on.
 *
 * `variants_json` and `moderation_json` are `jsonb` for the reason
 * `catalog_items.metadata` is: the set differs by kind (an image has a
 * thumbnail ladder, a video has `mp4` and `poster`) and by deployment
 * (`media.image_variants` is config), so columns would be null on most rows.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type ValueTransformer,
} from 'typeorm';
import type {
  BeforeAfterRole,
  MediaKind,
  MediaOwnerType,
  MediaStatus,
  MediaVariants,
  ModerationVerdict,
} from '@jeiger/contracts';

/**
 * `bigint` reaches Node from `pg` as a **string**, because a PostgreSQL bigint
 * does not fit a JS number in general. The two columns below do fit — a byte
 * count bounded by `UPLOAD_HARD_CEILING_BYTES` and a view counter — and both
 * are used in arithmetic and comparisons, where a string silently answers
 * `'9' > '10'` and every size limit stops working for exactly the files that
 * matter. So they are converted here rather than at each call site.
 *
 * `user_passkeys.sign_count` is typed `string` and converted where it is read;
 * that column is written from a WebAuthn counter and compared once. These two
 * are read by the limit checks, the ranking and the export, so the conversion
 * belongs on the column.
 */
export const bigintAsNumber: ValueTransformer = {
  to: (value: number | null) => value,
  from: (value: string | number | null): number | null =>
    value === null ? null : typeof value === 'number' ? value : Number(value),
};

@Entity({ name: 'media' })
/** The gallery read: one owner's items in the owner's order. */
@Index('media_owner_position_idx', ['ownerType', 'ownerId', 'status', 'position'])
/** The moderation console: oldest pending first. */
@Index('media_status_created_idx', ['status', 'createdAt'])
export class MediaRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'owner_type', type: 'text' })
  ownerType!: MediaOwnerType;

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId!: string;

  @Column({ type: 'text' })
  kind!: MediaKind;

  @Column({ type: 'text', default: 'pending' })
  status!: MediaStatus;

  /**
   * P85a · `MED-1`: whether a viewer sees this blurred until they ask.
   *
   * Stored rather than derived from `moderation_json` and the live thresholds,
   * for `published`'s reason one field down — a derivation stops remembering
   * what was actually decided the moment the configuration changes under it.
   */
  @Column({ type: 'boolean', default: false })
  sensitive!: boolean;

  /**
   * P85a: dHash of a 9×8 greyscale thumbnail, images only, `null` otherwise.
   *
   * `content_hash` above answers "have we seen these exact bytes"; this answers
   * "have we seen this picture", which survives a re-encode and is what the
   * `stolen_photo` signal compares across owners.
   */
  @Column({ name: 'perceptual_hash', type: 'text', nullable: true })
  perceptualHash!: string | null;

  @Column({ name: 'variants_json', type: 'jsonb', default: () => "'{}'::jsonb" })
  variants!: MediaVariants;

  @Column({ type: 'text', nullable: true })
  caption!: string | null;

  @Column({ type: 'text', nullable: true })
  label!: string | null;

  @Column({ name: 'before_after', type: 'text', nullable: true })
  beforeAfter!: BeforeAfterRole | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ name: 'moderation_json', type: 'jsonb', nullable: true })
  moderation!: ModerationVerdict | null;

  @Column({ name: 'original_key', type: 'text' })
  originalKey!: string;

  /** The type the *bytes* were, as sniffed. Never what the request declared. */
  @Column({ name: 'original_mime', type: 'text' })
  originalMime!: string;

  @Column({ name: 'content_hash', type: 'text' })
  contentHash!: string;

  @Column({ name: 'byte_size', type: 'bigint', transformer: bigintAsNumber })
  byteSize!: number;

  @Column({ type: 'int', nullable: true })
  width!: number | null;

  @Column({ type: 'int', nullable: true })
  height!: number | null;

  @Column({ name: 'duration_seconds', type: 'int', nullable: true })
  durationSeconds!: number | null;

  @Column({ name: 'view_count', type: 'bigint', default: 0, transformer: bigintAsNumber })
  viewCount!: number;

  /**
   * Whether the variants have been copied to the public bucket.
   *
   * Stored rather than derived from `status` and the config row, because
   * `media.public_owner_types` can change: an owner type removed from the list
   * leaves objects in the public bucket that a derivation would stop
   * remembering, and therefore stop deleting.
   */
  @Column({ name: 'published', type: 'boolean', default: false })
  published!: boolean;

  @Column({ name: 'uploaded_by', type: 'uuid' })
  uploadedBy!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
