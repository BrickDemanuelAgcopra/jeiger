/**
 * `BUSINESS_OPEN_STATE` — "is this listing open at this instant?" (P99a ·
 * `AIP-1`; ADR-133).
 *
 * The AI receptionist's `after_hours` mode rings the business while it is open
 * and answers itself while it is closed, and the answer is the hours engine's:
 * the weekly hours, the dated rows, the holidays and the closures, in the
 * listing's own zone. `modules/ai` may not read `businesses` or its hours
 * tables, and `SERVICE_PROVIDERS` says in as many words that it carries no
 * hours — so this is its own port, one question wide.
 *
 * `null` is "nobody knows" (no such listing, or no zone to read its hours in),
 * which a caller must not read as closed: the hours engine's own rule.
 */

export const BUSINESS_OPEN_STATE = Symbol.for('jeiger:business:open-state');

export interface BusinessOpenStatePort {
  isOpenAt(businessId: string, at: Date): Promise<boolean | null>;
}
