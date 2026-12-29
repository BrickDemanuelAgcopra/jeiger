import 'server-only';

/**
 * Services Marketplace's reads over P80's `/admin/services/*` (`SVC-1`; P95 ·
 * TASK-095). Every one asks `permission.services.read` and is parsed with its
 * contracts schema; the two list wrappers contracts does not export (projects,
 * questionnaires) are composed here from the item schemas.
 */

import {
  AppointmentListSchema,
  LeadCreditRequestPageSchema,
  ServiceLeadListSchema,
  ServiceMetricsSchema,
  ServiceProjectLeadSchema,
  ServiceProjectSchema,
  ServiceQuestionnaireSchema,
  ServiceRulesViewSchema,
  type AppointmentStatus,
  type LeadCreditRequestPage,
  type LeadCreditStatus,
  type ServiceLeadStatus,
  type ServiceProjectStatus,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** The console's page size. The routes allow up to 100. */
export const SERVICES_PAGE_SIZE = 25;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

const ProjectPageSchema = z
  .object({ items: z.array(ServiceProjectSchema), total: z.int().min(0) })
  .strict();
export type ServiceProjectPage = z.infer<typeof ProjectPageSchema>;

const ProjectDetailSchema = z
  .object({ project: ServiceProjectSchema, leads: z.array(ServiceProjectLeadSchema) })
  .strict();
export type ServiceProjectDetail = z.infer<typeof ProjectDetailSchema>;

export async function listProjects(filter: {
  readonly status?: ServiceProjectStatus | undefined;
  readonly categoryId?: string | undefined;
  readonly offset: number;
}): Promise<ReadResult<ServiceProjectPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/services/projects${queryString({ ...filter, limit: SERVICES_PAGE_SIZE })}`,
    ),
    ProjectPageSchema,
  );
}

export async function projectDetail(projectId: string): Promise<ReadResult<ServiceProjectDetail>> {
  return parsed(
    await readApi<unknown>(`/admin/services/projects/${encodeURIComponent(projectId)}`),
    ProjectDetailSchema,
  );
}

export async function listLeads(filter: {
  readonly status?: ServiceLeadStatus | undefined;
  readonly businessId?: string | undefined;
  readonly offset: number;
}): Promise<ReadResult<z.infer<typeof ServiceLeadListSchema>>> {
  return parsed(
    await readApi<unknown>(
      `/admin/services/leads${queryString({ ...filter, limit: SERVICES_PAGE_SIZE })}`,
    ),
    ServiceLeadListSchema,
  );
}

/** `GET /admin/services/lead-credit-requests` — TASK-323, oldest first within a status. */
export async function listLeadCreditRequests(filter: {
  readonly status?: LeadCreditStatus | undefined;
  readonly offset: number;
}): Promise<ReadResult<LeadCreditRequestPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/services/lead-credit-requests${queryString({ ...filter, limit: SERVICES_PAGE_SIZE })}`,
    ),
    LeadCreditRequestPageSchema,
  );
}

export async function listAppointments(filter: {
  readonly status?: AppointmentStatus | undefined;
  readonly businessId?: string | undefined;
  readonly offset: number;
}): Promise<ReadResult<z.infer<typeof AppointmentListSchema>>> {
  return parsed(
    await readApi<unknown>(
      `/admin/services/appointments${queryString({ ...filter, limit: SERVICES_PAGE_SIZE })}`,
    ),
    AppointmentListSchema,
  );
}

export async function serviceRules(
  region: string | undefined,
): Promise<ReadResult<z.infer<typeof ServiceRulesViewSchema>>> {
  return parsed(
    await readApi<unknown>(`/admin/services/rules${queryString({ region })}`),
    ServiceRulesViewSchema,
  );
}

export async function businessMetrics(
  businessId: string,
): Promise<ReadResult<z.infer<typeof ServiceMetricsSchema>>> {
  return parsed(
    await readApi<unknown>(`/admin/services/businesses/${encodeURIComponent(businessId)}/metrics`),
    ServiceMetricsSchema,
  );
}

const QuestionnaireListSchema = z.object({ items: z.array(ServiceQuestionnaireSchema) }).strict();

export async function listQuestionnaires(): Promise<
  ReadResult<z.infer<typeof QuestionnaireListSchema>>
> {
  return parsed(await readApi<unknown>('/admin/services/questionnaires'), QuestionnaireListSchema);
}

const QuestionnaireReadSchema = z
  .object({ questionnaire: ServiceQuestionnaireSchema.nullable() })
  .strict();

export async function questionnaireFor(
  categoryId: string,
): Promise<ReadResult<z.infer<typeof QuestionnaireReadSchema>>> {
  return parsed(
    await readApi<unknown>(`/admin/services/questionnaires/${encodeURIComponent(categoryId)}`),
    QuestionnaireReadSchema,
  );
}
