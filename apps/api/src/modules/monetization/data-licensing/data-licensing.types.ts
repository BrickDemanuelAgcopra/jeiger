/**
 * Data licensing's refusals (TASK-106d · `MON-3`).
 */

import type { DataLicensingRejection } from '@jeiger/contracts';

// Moved to contracts at TASK-106r so the dashboard words every refusal.
export { DATA_LICENSING_REJECTIONS, type DataLicensingRejection } from '@jeiger/contracts';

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
