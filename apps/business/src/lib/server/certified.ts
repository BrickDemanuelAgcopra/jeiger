import 'server-only';

/**
 * A business's place in the Certified Partner Program, read for the
 * Certified Partner section (TASK-106g · `MON-3`; P106a/b's routes, first
 * called here).
 *
 * Every read is parsed with the contracts wire schema through `readApi`, so a
 * shape this console does not recognise is the `unavailable` panel. Every
 * route asks `permission.billing.manage` at the business (PRD §12 q1100).
 */

import {
  CertificationListSchema,
  CertifiedProgramListSchema,
  PartnerBillingAccountSchema,
  PartnerStatementListSchema,
  PartnerStatementSchema,
  ReferralJobListSchema,
  ReferralJobSchema,
  type Certification,
  type CertifiedProgram,
  type PartnerBillingAccount,
  type PartnerStatement,
  type PartnerStatementList,
  type ReferralJob,
  type ReferralJobList,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** The open programs in this business's categories (and their parents). */
export async function availablePrograms(
  businessId: string,
): Promise<ReadResult<readonly CertifiedProgram[]>> {
  const read = await readApi(`${base(businessId)}/certified-programs`, CertifiedProgramListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

/** This business's applications and memberships, newest first. */
export async function certifications(
  businessId: string,
): Promise<ReadResult<readonly Certification[]>> {
  const read = await readApi(`${base(businessId)}/certifications`, CertificationListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function referralJobs(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<ReferralJobList>> {
  return readApi(
    `${base(businessId)}/referral-jobs${queryString({ after })}`,
    ReferralJobListSchema,
  );
}

export async function referralJob(
  businessId: string,
  jobId: string,
): Promise<ReadResult<ReferralJob>> {
  return readApi(
    `${base(businessId)}/referral-jobs/${encodeURIComponent(jobId)}`,
    ReferralJobSchema,
  );
}

export async function partnerBilling(
  businessId: string,
): Promise<ReadResult<PartnerBillingAccount>> {
  return readApi(`${base(businessId)}/partner-billing`, PartnerBillingAccountSchema);
}

export async function partnerStatements(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<PartnerStatementList>> {
  return readApi(
    `${base(businessId)}/partner-statements${queryString({ after })}`,
    PartnerStatementListSchema,
  );
}

export async function partnerStatement(
  businessId: string,
  statementId: string,
): Promise<ReadResult<PartnerStatement>> {
  return readApi(
    `${base(businessId)}/partner-statements/${encodeURIComponent(statementId)}`,
    PartnerStatementSchema,
  );
}
