/**
 * Names data licensing writes into `admin_audit`, and its bounds (TASK-106d).
 */

export const DATA_LICENSING_AUDIT_ENTITY_TYPES = {
  dataset: 'dataset',
  licence: 'data_licence',
} as const;

export const DATA_LICENSING_AUDIT_ACTIONS = {
  datasetCreate: 'dataset.create',
  datasetUpdate: 'dataset.update',
  datasetTransition: 'dataset.transition',
  licenceOffer: 'data_licence.offer',
  licenceDecline: 'data_licence.decline',
  licenceTerminate: 'data_licence.terminate',
} as const;

/** TASK-106j: the queue, job and scheduler of the hourly billing run. */
export const DATA_LICENSING_QUEUE = 'data-licensing' as const;
export const DATA_LICENCE_BILLING_JOB = 'data-licence-billing' as const;
export const DATA_LICENCE_BILLING_SCHEDULER_ID = 'data-licence-billing-cron' as const;

/** Page sizes for the keyset lists. */
export const DATA_LICENSING_DEFAULT_PAGE = 50;
export const DATA_LICENSING_MAX_PAGE = 100;

/** Facts asked of a source per page while a release is made. */
export const DATASET_FACT_PAGE = 1_000;

/**
 * The most rows one release may hold. Not a product rule — a bound on what
 * one request builds in memory and one row of `data_releases` stores; a
 * dataset that needs more needs fewer dimensions (PRD §12 q1120).
 */
export const DATA_RELEASE_MAX_ROWS = 50_000;
