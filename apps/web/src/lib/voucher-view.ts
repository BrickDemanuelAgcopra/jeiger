/**
 * Merchant vouchers on the consumer site (TASK-338 · `PAY-4`): the two
 * addresses and the one figure a buyer compares offers by. Pure.
 */

export const MY_VOUCHERS_PATH = '/vouchers';

export function businessVouchersHref(slug: string): string {
  return `/biz/${encodeURIComponent(slug)}/vouchers`;
}

/** The discount of a deal: the contracts' rule, which the phone applies too. */
export { voucherSavingPercent as savingPercent } from '@jeiger/contracts';
