/**
 * `BUSINESS_BRANDING` — "which logo may another surface draw for this
 * listing?" (TASK-101o · `ADS-3`; PRD §12 q998).
 *
 * A co-branded advertisement draws its partner listing's logo beside the
 * brand. The logo is `PAGE-1`'s upgrade: the listing's own page shows it only
 * while the owner's plan carries `branding`, and a card elsewhere must follow
 * the same rule — so the answer is the page's own (`PageUpgradesService`), and
 * `modules/ads` never reads `businesses` or an entitlement. `null` is "no logo
 * to draw": no such listing, not published, no logo, or no `branding`.
 */

export const BUSINESS_BRANDING = Symbol.for('jeiger:business:branding');

export interface BusinessBrandingPort {
  /** The logo's media id, by the listing page's own rule; `null` for none. */
  logoOf(businessId: string): Promise<string | null>;

  /**
   * TASK-326 · whether the listing's own page is kept clear of other
   * businesses' advertising (the Enhanced profile). `false` for a listing that
   * does not exist. Throws when it cannot be answered — see
   * `PageUpgradesService.keepsCompetitorsOut`.
   */
  keepsCompetitorsOut(businessId: string): Promise<boolean>;
}
