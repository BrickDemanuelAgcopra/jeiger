import 'server-only';

/**
 * Monetization ▸ Certified Partner Program — the reads (TASK-106f · `MON-3`;
 * ADR-162, ADR-163), each parsed with its contracts wire schema so a shape the
 * API changes fails here as "unavailable" rather than drawing a wrong figure
 * (the P51 rule).
 *
 * Every route here asks `permission.services.read` (PRD §12 q1100), the
 * program's own console key; it is non-mutating, so the Read-only Auditor sees
 * the whole console. The writes are `certified-partners.actions.ts`.
 */

import {
  CertificationPageSchema,
  CertificationSchema,
  CertifiedProgramListSchema,
  CertifiedProgramSchema,
  PartnerStatementListSchema,
  PartnerStatementSchema,
  ReferralJobListSchema,
  ReferralJobSchema,
  type Certification,
  type CertificationPage,
  type CertificationState,
  type CertifiedProgram,
  type PartnerStatement,
  type PartnerStatementList,
  type PartnerStatementStatus,
  type ReferralJob,
  type ReferralJobList,
  type ReferralJobState,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One page of each list, under the API's maximum of 100. */
export const CPP_PAGE_SIZE = 25;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

const one = (base: string, id: string): string => `${base}/${encodeURIComponent(id)}`;

/** Every program, newest first. */
export async function listPrograms(): Promise<ReadResult<CertifiedProgram[]>> {
  const result = await parsed('/admin/certified-programs', CertifiedProgramListSchema);
  return result.ok ? { ok: true, data: result.data.items } : result;
}

export function getProgram(id: string): Promise<ReadResult<CertifiedProgram>> {
  return parsed(one('/admin/certified-programs', id), CertifiedProgramSchema);
}

/** Applications and members, newest first, by program and state (`GET /admin/certifications`). */
export function listCertifications(filter: {
  readonly programId?: string;
  readonly state?: CertificationState;
  readonly after?: string;
}): Promise<ReadResult<CertificationPage>> {
  return parsed(
    `/admin/certifications${queryString({
      programId: filter.programId,
      state: filter.state,
      after: filter.after,
      limit: CPP_PAGE_SIZE,
    })}`,
    CertificationPageSchema,
  );
}

export function getCertification(id: string): Promise<ReadResult<Certification>> {
  return parsed(one('/admin/certifications', id), CertificationSchema);
}

/** Referred jobs, newest first; `state=disputed` is the dispute queue. */
export function listReferralJobs(filter: {
  readonly state?: ReferralJobState;
  readonly after?: string;
}): Promise<ReadResult<ReferralJobList>> {
  return parsed(
    `/admin/referral-jobs${queryString({
      state: filter.state,
      after: filter.after,
      limit: CPP_PAGE_SIZE,
    })}`,
    ReferralJobListSchema,
  );
}

export function getReferralJob(id: string): Promise<ReadResult<ReferralJob>> {
  return parsed(one('/admin/referral-jobs', id), ReferralJobSchema);
}

/** Partner statements, newest first, by status and business. */
export function listStatements(filter: {
  readonly status?: PartnerStatementStatus;
  readonly businessId?: string;
  readonly after?: string;
}): Promise<ReadResult<PartnerStatementList>> {
  return parsed(
    `/admin/partner-statements${queryString({
      status: filter.status,
      businessId: filter.businessId,
      after: filter.after,
      limit: CPP_PAGE_SIZE,
    })}`,
    PartnerStatementListSchema,
  );
}

export function getStatement(id: string): Promise<ReadResult<PartnerStatement>> {
  return parsed(one('/admin/partner-statements', id), PartnerStatementSchema);
}
