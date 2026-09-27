'use client';

/**
 * A services refusal, worded by its reason where this app has a sentence for
 * it (`serviceRefusalKey`) and in the API's own words otherwise.
 *
 * `invalid_answers` and `invalid` are drawn on their fields by the form, so
 * the sentence here is the summary above the button; a 503 has no reason at
 * all (q680) and is worded by its status — "nothing was sent".
 */

import { useTranslations } from 'next-intl';

import type { ActionResult } from '@/actions/action-result';
import { serviceRefusalKey } from '@/lib/services-view';

export function ServiceRefusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (result === undefined || result.ok) return null;
  const key = serviceRefusalKey(result.code);
  const detail = result.details?.['slot'];
  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
      data-testid="service-refusal"
      data-code={result.code}
    >
      {key === undefined ? result.message : t(key)}
      {detail === undefined ? null : ` ${t(`services.slots.${detail}`)}`}
    </p>
  );
}
