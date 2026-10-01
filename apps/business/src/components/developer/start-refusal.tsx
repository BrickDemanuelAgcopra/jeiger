/**
 * Why a "new …" form is not drawn (P93c) — a sentence in its place, never a
 * form the write would refuse (P82b: a control that offers nothing says why).
 * `api.access` is worded by `can()`'s step, never by a plan (P72) — and by
 * whose plan it is: a listing owner's, or a Pro Network founder's (ADR-138 §2).
 */

import { getTranslations } from 'next-intl/server';

import type { ApiOwnerType } from '@jeiger/contracts';

import { ACCESS_MESSAGES, type StartRefusal } from '@/lib/developer-view';

export async function StartRefusalNotice({
  ownerType,
  refusal,
  testId,
}: {
  readonly ownerType: ApiOwnerType;
  readonly refusal: StartRefusal;
  readonly testId: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('developer');
  const text =
    refusal.kind === 'access'
      ? t(`${ACCESS_MESSAGES[ownerType]}.${refusal.reason}`)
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
