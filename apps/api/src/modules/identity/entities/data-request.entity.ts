/**
 * `data_requests` — subject access, immediate erasure and support-assisted
 * recovery, in one table (`AUTH-6`, feature map §1 and §38).
 *
 * One table with a `kind`, because feature map §38 gives the support console a
 * single list ("moderation history, appeals, refunds, data requests") and
 * because all three rows are the same thing: somebody asked for something about
 * an account, and a job or an operator has to finish it. Three tables would be
 * one table written three times and one console joining them back together.
 *
 * **`user_id` is nullable, and only for `recovery`.** A person asking support
 * to get them back into their account is by definition someone who could not
 * sign in, and the identifier they name may match no account at all. Refusing
 * to record the request until it matches would throw away the one case the
 * feature exists for.
 *
 * **The claimed identifier is a ciphertext plus a blind index, never text.**
 * `subject_index` is the same keyed HMAC `users.email_index` and
 * `users.phone_index` use, so an operator searching by address finds the
 * request with one indexed equality, and `subject_encrypted` is the AES-256-GCM
 * envelope that lets the *matched* address be shown back on one request at a
 * time. A `text` column here would be a second, unencrypted copy of the column
 * PDD §15 requires be encrypted — and one that a console lists in bulk.
 *
 * **The download is an application token, not a signed URL.**
 * `StorageService` caps a signed URL at an hour, and `AUTH-6`'s "signed,
 * expiring download" has to survive an email round trip and a weekend. So the
 * link carries an opaque token whose `sha256` is `download_token_hash`, the
 * endpoint verifies it against `download_expires_at`, and only then mints a
 * short-lived signed URL. The bucket's ceiling is never widened, and revoking a
 * download is one `UPDATE` rather than an unrevocable URL already in an inbox.
 *
 * **`object_key` is where the export lives, and it is deliberately not in any
 * response.** Combined with a bucket credential it is the export itself.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { DataRequestKind, DataRequestStatus } from '@jeiger/contracts';

@Entity({ name: 'data_requests' })
@Index('data_requests_user_idx', ['userId', 'requestedAt'])
@Index('data_requests_status_idx', ['status', 'requestedAt'])
@Index('data_requests_subject_idx', ['subjectIndex'])
export class DataRequest {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** Null only for a `recovery` request whose claimant could not be matched. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  /** `export | erasure | recovery`; a CHECK constraint mirrors the enum. */
  @Column({ type: 'text' })
  kind!: DataRequestKind;

  /** `pending | processing | ready | completed | failed | rejected`. */
  @Column({ type: 'text', default: 'pending' })
  status!: DataRequestStatus;

  /** Keyed HMAC of the identifier the requester named. The only way to search. */
  @Column({ name: 'subject_index', type: 'text', nullable: true })
  subjectIndex!: string | null;

  /** AES-256-GCM envelope, AAD `data_requests.subject`. */
  @Column({ name: 'subject_encrypted', type: 'bytea', nullable: true })
  subjectEncrypted!: Buffer | null;

  /** Keyed hash of the asking IP, as on `user_tokens`. Never rendered back. */
  @Column({ name: 'requested_ip_hash', type: 'text', nullable: true })
  requestedIpHash!: string | null;

  /** Private-bucket key of the built export. Never leaves the server. */
  @Column({ name: 'object_key', type: 'text', nullable: true })
  objectKey!: string | null;

  /** `sha256` of the single-use download token that was emailed. */
  @Column({ name: 'download_token_hash', type: 'text', nullable: true })
  downloadTokenHash!: string | null;

  @Column({ name: 'download_expires_at', type: 'timestamptz', nullable: true })
  downloadExpiresAt!: Date | null;

  @Column({ name: 'size_bytes', type: 'bigint', nullable: true })
  sizeBytes!: string | null;

  /** What the requester said, or what an operator recorded when closing it. */
  @Column({ type: 'text', nullable: true })
  note!: string | null;

  /** The admin who closed it. Null while the queue or a job owns the row. */
  @Column({ name: 'handled_by', type: 'uuid', nullable: true })
  handledBy!: string | null;

  @CreateDateColumn({ name: 'requested_at', type: 'timestamptz' })
  requestedAt!: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;
}
