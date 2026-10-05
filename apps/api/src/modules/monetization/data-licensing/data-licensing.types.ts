/**
 * Data licensing's refusals (TASK-106d · `MON-3`).
 */

export const DATA_LICENSING_REJECTIONS = [
  'not_found',
  'invalid',
  'invalid_transition',
  'switched_off',
  /** `data_licensing.k_min` has never been written: nothing can be released. */
  'not_configured',
  /** The dataset's source is not registered in this process, or no longer has its columns. */
  'source_unavailable',
  /** Only a draft dataset is edited; only a published one is requested or offered. */
  'not_published',
  /** A dataset key already taken. */
  'duplicate_key',
  /** The business already holds an open licence for this dataset. */
  'already_licensed',
  /** A release asked for outside the licence's dates, or of a licence that is not active. */
  'not_in_force',
  /** A release would hold more rows than one may. */
  'too_large',
] as const;
export type DataLicensingRejection = (typeof DATA_LICENSING_REJECTIONS)[number];

/** A write the rules refuse. The controller maps the reason to a status. */
export class DataLicensingRejectedError extends Error {
  constructor(
    readonly reason: DataLicensingRejection,
    message: string,
  ) {
    super(message);
    this.name = 'DataLicensingRejectedError';
  }
}
