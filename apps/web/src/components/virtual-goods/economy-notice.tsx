/**
 * What an economy page says instead of itself (P102c · `RPS-8`).
 *
 * The routes are `@Requires('rps.cosmetics')`, behind the `virtual_goods`
 * flag that stays off until the legal sign-off (PRD §12 q1017): a 403 whose
 * step is `flag` says the shop is not open here, any other refusal shows the
 * API's sentence, and a read that came back with nothing says so. Never an
 * empty shop, which would be a claim nobody made.
 */

import { getTranslations } from 'next-intl/server';

import type { Refused } from '@/lib/server/dating';

export async function EconomyNotice({
  refused,
}: {
  /** `null` when the read answered nothing. */
  readonly refused: Refused | null;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('virtualGoods');
  const sentence =
    refused === null
      ? t('unreadable')
      : refused.reason === 'flag'
        ? t('closed')
        : refused.message || t('unreadable');
  return (
    <p className="type-body-sm text-foreground-muted" data-testid="economy-closed">
      {sentence}
    </p>
  );
}

/** The age gate's answer, in words (PRD §12.1 #6: adults only). */
export async function EligibilityNotice({
  reason,
}: {
  readonly reason: 'age' | 'age_unknown' | null;
}): Promise<React.JSX.Element | null> {
  if (reason === null) return null;
  const t = await getTranslations('virtualGoods');
  return (
    <output
      className="block rounded-md border border-warning bg-warning-soft px-3 py-2 text-sm"
      data-testid="economy-age"
    >
      {t(`eligibility.${reason}`)}
    </output>
  );
}
