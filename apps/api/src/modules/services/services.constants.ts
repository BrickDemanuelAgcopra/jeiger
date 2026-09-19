/**
 * The services module's closed vocabularies that are not product rules (P80):
 * audit action names and entity types, and the page-size ceiling. Product rules
 * are config rows (`services.*`), never constants here.
 */

export const SERVICES_AUDIT_ACTIONS = {
  questionnairePut: 'services.questionnaire.put',
} as const;

export const SERVICES_ENTITY_TYPES = {
  questionnaire: 'service_questionnaire',
} as const;

/** The default page when a list is asked for without a size. */
export const SERVICES_DEFAULT_PAGE = { limit: 20, offset: 0 } as const;

/** The permission a lead, a quote and an appointment are worked under (feature map §24). */
export const LEAD_PERMISSION = 'permission.inbox.manage' as const;
