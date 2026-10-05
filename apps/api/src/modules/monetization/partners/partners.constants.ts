/**
 * Names the Certified Partner Program writes into `admin_audit` (TASK-106a).
 */

export const PARTNER_AUDIT_ENTITY_TYPES = {
  program: 'certified_program',
  certification: 'certification',
  referralJob: 'referral_job',
} as const;

export const PARTNER_AUDIT_ACTIONS = {
  programCreate: 'certified_program.create',
  programUpdate: 'certified_program.update',
  programTransition: 'certified_program.transition',
  certificationAudit: 'certification.audit',
  certificationDecision: 'certification.decision',
  disputeResolve: 'referral_job.dispute_resolve',
} as const;

/**
 * TASK-106b · the partner billing queue, drained by `api-worker` alone: one
 * hourly job (`partners.billing_cron`) that raises, charges and reconciles.
 */
export const PARTNERS_QUEUE = 'partners';
export const PARTNER_BILLING_JOB = 'partner-billing';
export const PARTNER_BILLING_SCHEDULER_ID = 'partner-billing-scheduler';

/** Page sizes for the keyset lists. */
export const PARTNERS_DEFAULT_PAGE = 50;
export const PARTNERS_MAX_PAGE = 100;
