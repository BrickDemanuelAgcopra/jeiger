/**
 * The `services` queue's job names and payloads (P84b · `AI-1`, `INB-1`).
 *
 * One job today. It earns its own queue rather than a name on an existing one
 * because it **waits on a vendor** — up to `services.lead_summary_timeout_ms`
 * — and a slow model call must not sit in front of work somebody is waiting
 * for. Named after the module rather than the job, because `modules/services`
 * has had no background work until now and §21 names several things that will
 * be (response-quality scoring, lead expiry) .
 *
 * No delayed jobs, so no instant in the key (P82a's rule is about a job whose
 * row can be rescheduled out from under it). The key is the lead, once: a lead
 * is summarised when its thread opens and the project it summarises does not
 * change afterwards — see the service for why a later project edit is
 * deliberately not re-summarised.
 *
 * `api-core` enqueues (`LeadRouter`, after the thread commits); `api-worker`
 * drains (`ServicesJobsModule`).
 */

/** `QUEUE_NAMES`' entry, named once so the module and the processor agree. */
export const SERVICES_QUEUE = 'services' as const;

/** Write one lead's AI summary into its thread. */
export const LEAD_SUMMARY_JOB = 'services-lead-summary';

export interface LeadSummaryJob {
  readonly leadId: string;
}

export function leadSummaryKey(leadId: string): string {
  return `services:lead-summary:${leadId}`;
}
