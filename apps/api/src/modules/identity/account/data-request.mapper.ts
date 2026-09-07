/**
 * `data_requests` row → wire shape (`AUTH-6`).
 *
 * Two mappers rather than one, and the difference between them is the point:
 * the subject's view and the operator's view of the same row expose different
 * columns, and a single mapper with a boolean would eventually be called with
 * the wrong one.
 *
 * **Neither ever renders `object_key`, `download_token_hash` or
 * `subject_encrypted`.** The first is the export's location, which combined
 * with a bucket credential is the export; the second is the digest of a live
 * credential; the third is somebody's address. The operator's view adds only
 * `userId`, the note and who closed it.
 *
 * `size_bytes` is a `bigint`, which the `pg` driver hands back as a string
 * because a JavaScript number cannot hold every one — so it is parsed here,
 * once, rather than at each call site where a `Number(row.sizeBytes)` would
 * eventually be forgotten and serialise a string into a numeric field.
 */

import type { AdminDataRequest, DataRequest as DataRequestDto } from '@jeiger/contracts';

import type { DataRequest } from '../entities/data-request.entity.js';

/** What the subject sees at `/me/account/requests`. */
export function toDataRequest(row: DataRequest): DataRequestDto {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    requestedAt: row.requestedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    downloadExpiresAt: row.downloadExpiresAt?.toISOString() ?? null,
    sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
  };
}

/** What the Super Admin's subject-access-request manager sees. */
export function toAdminDataRequest(row: DataRequest): AdminDataRequest {
  return {
    ...toDataRequest(row),
    userId: row.userId,
    note: row.note,
    handledBy: row.handledBy,
  };
}
