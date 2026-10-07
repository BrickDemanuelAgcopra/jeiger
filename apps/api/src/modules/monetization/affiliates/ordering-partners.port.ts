/**
 * `ORDERING_PARTNERS` — "which integration partner is this ordering provider?"
 * (TASK-106i · `MON-4`, `RST-3`; PRD §12 q882; ADR-167).
 *
 * `restaurant/ordering` records provider-reported claims and reconciles them
 * against the provider's statements, but the partner registry is this
 * module's. This is the one fact it needs: the live partner a provider is, so
 * a claim can be priced with that partner as `fee_schedule.partner_id` and a
 * statement can say whose it was. Read-only; `null` for a provider no live
 * partner is.
 */

import type { PartnerState } from '@jeiger/contracts';

export interface OrderingPartner {
  readonly partnerId: string;
  readonly state: PartnerState;
}

export interface OrderingPartnersPort {
  partnerFor(provider: string): Promise<OrderingPartner | null>;
}

export const ORDERING_PARTNERS = Symbol.for('jeiger:monetization:ordering-partners');
