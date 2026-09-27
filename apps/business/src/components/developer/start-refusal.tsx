/**
 * Why a "new …" form is not drawn (P93c) — a sentence in its place, never a
 * form the write would refuse (P82b: a control that offers nothing says why).
 * `api.access` is worded by `can()`'s step, never by a plan (P72).
 */

import { getTranslations } from 'next-intl/server';

import type { StartRefusal } from '@/lib/developer-view';

export async function StartRefusalNotice({
  refusal,
  testId,
}: {
  readonly refusal: StartRefusal;
  readonly testId: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('developer');
  const text =
    refusal.kind === 'access'
      ? t(`access.${refusal.reason}`)
      : refusal.kind === 'limit'
        ? t('start.limit', { max: refusal.max })
        : t(`start.${refusal.kind}`);
  return (
    <p
      className="text-sm text-foreground-muted"
      data-testid={testId}
      data-refusal={refusal.kind === 'access' ? `access:${refusal.reason}` : refusal.kind}
    >
      {text}
    </p>
  );
}
