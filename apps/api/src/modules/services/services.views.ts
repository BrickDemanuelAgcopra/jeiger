/**
 * Rows to wire shapes (P80). Every shape is a `@jeiger/contracts` schema, and
 * the business's view of a project is built here from the consumer's row with
 * the coordinates left out — the one place that could forget to.
 */

import {
  DEFAULT_SERVICE_SETTINGS,
  type Appointment,
  type Coordinates,
  type ServiceBudget,
  type ServiceLead,
  type ServiceProject,
  type ServiceProjectLead,
  type ServiceQuestionnaire,
  type ServiceQuote,
  type ServiceSettings,
} from '@jeiger/contracts';

import type {
  ServiceAppointmentRow,
  ServiceLeadRow,
  ServiceProjectRow,
  ServiceQuestionnaireRow,
  ServiceQuoteRow,
  ServiceSettingsRow,
} from './entities/services.entities.js';

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => (value === null ? null : iso(value));
const minorOrNull = (value: string | null): number | null =>
  value === null ? null : Number(value);

/** A `date` column as `YYYY-MM-DD` whatever the driver handed back. */
export function calendarDateOf(value: string | Date | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.slice(0, 10);
}

export function budgetOf(row: ServiceProjectRow): ServiceBudget | null {
  if (row.budgetCurrency === null) return null;
  return {
    minMinor: minorOrNull(row.budgetMinMinor),
    maxMinor: minorOrNull(row.budgetMaxMinor),
    currency: row.budgetCurrency,
  };
}

function projectCore(row: ServiceProjectRow) {
  return {
    id: row.id,
    categoryId: row.categoryId,
    status: row.status,
    title: row.title,
    description: row.description,
    timing: row.timing,
    desiredDate: calendarDateOf(row.desiredDate),
    budget: budgetOf(row),
    locationLabel: row.locationLabel,
    answers: row.answers,
    questions: row.questions,
    photoMediaIds: row.photoMediaIds,
  };
}

export function toProject(
  row: ServiceProjectRow,
  coordinates: Coordinates,
  leadCount: number,
): ServiceProject {
  return {
    ...projectCore(row),
    coordinates,
    nearbyOptIn: row.nearbyOptIn,
    hiredLeadId: row.hiredLeadId,
    openedAt: isoOrNull(row.openedAt),
    expiresAt: isoOrNull(row.expiresAt),
    closedAt: isoOrNull(row.closedAt),
    leadCount,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function toQuote(row: ServiceQuoteRow, now: Date): ServiceQuote {
  return {
    id: row.id,
    leadId: row.leadId,
    businessId: row.businessId,
    priceType: row.priceType,
    amountMinor: minorOrNull(row.amountMinor),
    maxAmountMinor: minorOrNull(row.maxAmountMinor),
    currency: row.currency,
    earliestStart: calendarDateOf(row.earliestStart),
    availabilityNote: row.availabilityNote,
    message: row.message,
    revision: row.revision,
    validUntil: iso(row.validUntil),
    expired: row.validUntil.getTime() <= now.getTime(),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function toProjectLead(
  lead: ServiceLeadRow,
  businessName: string | null,
  quote: ServiceQuoteRow | undefined,
  now: Date,
): ServiceProjectLead {
  return {
    id: lead.id,
    businessId: lead.businessId,
    businessName,
    source: lead.source,
    status: lead.status,
    conversationId: lead.conversationId,
    deliveredAt: iso(lead.deliveredAt),
    firstResponseAt: isoOrNull(lead.firstResponseAt),
    quote: quote === undefined ? null : toQuote(quote, now),
  };
}

/** The business's view of a lead: the project without its coordinates. */
export function toLead(
  lead: ServiceLeadRow,
  project: ServiceProjectRow,
  quote: ServiceQuoteRow | undefined,
  now: Date,
): ServiceLead {
  return {
    id: lead.id,
    businessId: lead.businessId,
    source: lead.source,
    status: lead.status,
    conversationId: lead.conversationId,
    deliveredAt: iso(lead.deliveredAt),
    viewedAt: isoOrNull(lead.viewedAt),
    firstResponseAt: isoOrNull(lead.firstResponseAt),
    respondedVia: lead.respondedVia,
    declineReason: lead.declineReason,
    project: { ...projectCore(project), openedAt: isoOrNull(project.openedAt) },
    quote: quote === undefined ? null : toQuote(quote, now),
  };
}

export function toSettings(businessId: string, row: ServiceSettingsRow | null): ServiceSettings {
  if (row === null) return { businessId, ...DEFAULT_SERVICE_SETTINGS, updatedAt: null };
  return {
    businessId,
    acceptingLeads: row.acceptingLeads,
    nearbyJobs: row.nearbyJobs,
    appointments: {
      mode: row.appointmentMode,
      bookingUrl: row.bookingUrl,
      slotMinutes: row.slotMinutes,
      windows: row.windows,
    },
    updatedAt: iso(row.updatedAt),
  };
}

export function toAppointment(row: ServiceAppointmentRow): Appointment {
  return {
    id: row.id,
    businessId: row.businessId,
    userId: row.userId,
    leadId: row.leadId,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    status: row.status,
    note: row.note,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function toQuestionnaire(row: ServiceQuestionnaireRow): ServiceQuestionnaire {
  return {
    id: row.id,
    categoryId: row.categoryId,
    version: row.version,
    active: row.active,
    questions: row.questions,
    updatedAt: iso(row.updatedAt),
  };
}
