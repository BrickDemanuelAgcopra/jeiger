/**
 * Merchant vouchers on the consumer site (TASK-338 · `PAY-4`): the two
 * addresses and the one figure a buyer compares offers by. Pure.
 */

export const MY_VOUCHERS_PATH = '/vouchers';

export function businessVouchersHref(slug: string): string {
  return `/biz/${encodeURIComponent(slug)}/vouchers`;
}

/** The discount of a deal, in whole percent, rounded down; 0 for a gift certificate. */
export function savingPercent(paidMinor: number, faceMinor: number): number {
  if (faceMinor <= 0 || paidMinor >= faceMinor) return 0;
  return Math.floor(((faceMinor - paidMinor) * 100) / faceMinor);
}
