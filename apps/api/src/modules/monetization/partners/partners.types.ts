/**
 * The Certified Partner Program's port and refusals (TASK-106a · `MON-3`).
 */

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
}

export const PARTNER_REJECTIONS = [
  'not_found',
  'conflict',
  'invalid',
  'invalid_transition',
  'frozen',
  'not_open',
  'not_eligible',
  'switched_off',
  'audit_required',
  // TASK-106b · partner billing.
  'not_payable',
  'billing_member_not_allowed',
  'unknown_method',
  'payments_frozen',
  'not_configured',
] as const;
export type PartnerRejection = (typeof PARTNER_REJECTIONS)[number];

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
