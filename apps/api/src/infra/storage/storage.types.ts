/**
 * The narrow S3 surface `StorageService` depends on.
 *
 * The AWS SDK's `S3Client` is generic over every command it can send; a unit
 * test asserting "the visibility check treats a MinIO 501 as indeterminate"
 * should not have to satisfy that. `test/infra/storage.types.test.ts` asserts
 * the real client satisfies this port.
 */

/** Which of the two buckets (ADR-005) an operation addresses. */
export type BucketKind = 'private' | 'public';

/** What a bucket-visibility check concluded. */
export type BucketVisibility = 'private' | 'public' | 'indeterminate';

export interface BucketVisibilityReport {
  readonly bucket: string;
  readonly visibility: BucketVisibility;
  /** Why — the check that decided it, or the error that prevented a decision. */
  readonly reason: string;
}

/** `S3Client#send`, minus the twenty overloads. */
export interface S3Sender {
  send(command: unknown): Promise<unknown>;
}

/**
 * One unsigned `GET` of `key` in `bucket`, as the world would send it: the
 * status and the body, nothing parsed. The visibility check's last resort
 * (TASK-108m) — it only ever asks for a key that does not exist.
 */
export type AnonymousReader = (
  bucket: string,
  key: string,
) => Promise<{ readonly status: number; readonly body: string }>;

/**
 * One object as a listing reports it (P12, `AUTH-6`).
 *
 * The three fields the two callers need and no more: the export manifest names
 * each of a user's files with its size, and the erasure sweep deletes them and
 * counts what it removed for the receipt.
 */
export interface StoredObject {
  readonly key: string;
  readonly sizeBytes: number;
  readonly lastModified: Date | null;
}
