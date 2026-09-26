/**
 * `BUSINESS_LEADS` — a business's own leads, for the public Leads API (P91 ·
 * `INT-1`, `MON-3`; ADR-118 §6).
 *
 * The integrator is the business's CRM pulling its own inbox, so the answer is
 * always scoped to one business the caller names, and the caller is the one
 * that knows which business an API credential belongs to. What leaves here is
 * less than the dashboard sees: no answers, no photos, no thread, no quote, and
 * the consumer's location only as the label the project already carries (P80).
 *
 * Reading marks nothing viewed — `LeadService.get` does, because a person
 * opening a lead is an act; a nightly sync is not.
 */

import type { PublicApiLead } from '@jeiger/contracts';

export const BUSINESS_LEADS = Symbol.for('jeiger:services:business-leads');

export interface BusinessLeadsPage {
  readonly items: readonly PublicApiLead[];
  readonly nextAfter: string | null;
}

export interface BusinessLeadsPort {
  get(businessId: string, leadId: string): Promise<PublicApiLead | null>;
  list(
    businessId: string,
    query: { readonly after: string | null; readonly limit: number },
  ): Promise<BusinessLeadsPage>;
}
