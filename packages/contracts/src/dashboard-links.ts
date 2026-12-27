/**
 * Where an alert to a business's members points (TASK-309 · `BIZ-14`; PRD §12
 * q1512, answering q834 and q901).
 *
 * `/b/:businessId/…` is the dashboard's own route tree, stored as a **path**
 * because that is all `DeepLinkTemplateSchema` takes. Three surfaces read it:
 * `apps/business` serves it, `apps/web` forwards it to the dashboard's origin,
 * and the phone opens it (in the browser, until it has the screen). None of
 * them imports another, so the shape is written once, here.
 */

/** The `deep_link_tpl` forms, for the seeded copy and the test that holds it to them. */
export const DASHBOARD_DEEP_LINK_TEMPLATES = {
  thread: '/b/{{businessId}}/inbox/{{conversationId}}',
  lead: '/b/{{businessId}}/quotes/{{leadId}}',
  appointments: '/b/{{businessId}}/quotes/appointments',
  gifts: '/b/{{businessId}}/gifts',
  reservations: '/b/{{businessId}}/reservations',
  waitlist: '/b/{{businessId}}/reservations/waitlist',
  reviews: '/b/{{businessId}}/reviews',
} as const;

/** A section of one business's dashboard: `dashboardPath(id, 'quotes', leadId)`. */
export function dashboardPath(businessId: string, ...segments: readonly string[]): string {
  return ['/b', businessId, ...segments].map((part) => encodeURI(part)).join('/');
}

/**
 * Is this a dashboard path, and nothing else?
 *
 * Strict because the answer decides a redirect to another origin: a uuid, then
 * plain segments. No dots, escapes or empty segments, so what is forwarded can
 * neither climb out of the listing nor name a host.
 */
export function isDashboardPath(path: string): boolean {
  return /^\/b\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/[A-Za-z0-9_-]+)*$/iu.test(path);
}
