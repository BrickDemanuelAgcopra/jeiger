/**
 * The Certified Partner Program's port and refusals (TASK-106a · `MON-3`).
 */

import type { CertifiedProgramBadge, PartnerRejection } from '@jeiger/contracts';

/**
 * `CERTIFIED_BUSINESSES` — "which of these listings carry the `certified`
 * badge?", asked by `modules/business`'s badge service without importing this
 * module (it injects the port `@Optional()`; a root without this module has
 * no badge to give).
 *
 * Never throws: a store that cannot answer is "nobody", the badge's
 * fail-toward-less posture — a badge withheld for a minute is a smaller error
 * than one shown for a member whose certification was revoked.
 */
export const CERTIFIED_BUSINESSES = Symbol.for('jeiger:monetization:certified-businesses');

export interface CertifiedBusinessesPort {
  certifiedAmong(businessIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * TASK-106o · q1101: the same members, each with the programs it holds the
   * badge in — the id a page reads the fair-price ranges by, and the label the
   * badge shows. A listing with none is absent from the map.
   */
  certifiedProgramsAmong(
    businessIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly CertifiedProgramBadge[]>>;
}

// The reasons live in contracts (TASK-106g), so the dashboard words every one.
export { PARTNER_REJECTIONS, type PartnerRejection } from '@jeiger/contracts';

/** A write the program's rules refuse. The controller maps the reason to a status. */
export class PartnerRejectedError extends Error {
  constructor(
    readonly reason: PartnerRejection,
    message: string,
  ) {
    super(message);
    this.name = 'PartnerRejectedError';
  }
}
