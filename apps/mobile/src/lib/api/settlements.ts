/**
 * Cost-share payments on the phone (P77 · TASK-077b · `CS-8`, `PAY-3`;
 * ADR-085 §7, PRD §12 q488).
 *
 * The phone **reads**; it does not take the card. "Pay" opens the web page for
 * the share (`/settlements/:chargeId`) in the system browser, for the reason
 * P76's gift checkout does (q474): a second card form here would be a second
 * place card data could be mishandled, and store billing is P78's. The push and
 * inbox notices deep-link `jeiger://settlements/:chargeId`, so the share itself
 * is native.
 *
 * Every response is **parsed, never cast** (P56's rule).
 */

import {
  MySettlementChargeSchema,
  MySettlementsSchema,
  type MySettlementCharge,
  type MySettlements,
} from '@jeiger/contracts';

import { siteBaseUrl } from '../env';
import { api } from './client';

export async function mySettlements(): Promise<MySettlements> {
  return api({ path: '/me/settlements' }, MySettlementsSchema);
}

export async function mySettlementCharge(chargeId: string): Promise<MySettlementCharge> {
  return api(
    { path: `/me/settlements/charges/${encodeURIComponent(chargeId)}` },
    MySettlementChargeSchema,
  );
}

/** The web page that pays one share, which the phone opens rather than re-implementing. */
export function sharePaymentUrl(chargeId: string): string {
  return `${siteBaseUrl()}/settlements/${encodeURIComponent(chargeId)}`;
}
