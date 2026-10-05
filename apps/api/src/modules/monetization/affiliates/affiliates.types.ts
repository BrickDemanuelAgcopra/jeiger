/**
 * The affiliate program's refusals (TASK-106c · `MON-4`).
 */

export const AFFILIATE_REJECTIONS = [
  'not_found',
  'invalid',
  'invalid_transition',
  'switched_off',
  /** A business or an account that is already a live partner. */
  'already_partner',
  /** An `integration` partner carries no links. */
  'not_linking',
  /** The partner is not `active`, or no contract is in force. */
  'not_active',
  /** A link to the partner's own product or venue. */
  'own_target',
  /** No such public product or published listing. */
  'unknown_target',
  /**
   * Following a link: no such code, a disabled link, or a partner or contract
   * that is not active — one reason, so a code cannot be probed for which.
   */
  'unknown_code',
] as const;
export type AffiliateRejection = (typeof AFFILIATE_REJECTIONS)[number];

/** A write the program's rules refuse. The controller maps the reason to a status. */
export class AffiliateRejectedError extends Error {
  constructor(
    readonly reason: AffiliateRejection,
    message: string,
  ) {
    super(message);
    this.name = 'AffiliateRejectedError';
  }
}
