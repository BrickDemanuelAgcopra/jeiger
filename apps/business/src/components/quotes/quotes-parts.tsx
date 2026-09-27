'use client';

/**
 * The pieces every Quotes form shares (P93b): a refusal worded from
 * `quotes.refusals.*`, and the field error a control shows.
 *
 * A refusal whose code this console has no sentence for keeps the API's own
 * message (`quoteRefusalKey` answers `undefined`), because a wording invented
 * for an unrecognised code is a guess about what went wrong.
 */

import { useTranslations } from 'next-intl';

import type { ActionResult } from '@/actions/action-result';
import { controlOf } from '@/lib/quotes-form';
import { quoteRefusalKey } from '@/lib/quotes-view';

export function QuotesRefusal({
  state,
  testId = 'quotes-refusal',
}: {
  readonly state: ActionResult<unknown> | undefined;
  readonly testId?: string;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (state === undefined || state.ok) return null;
  const key = quoteRefusalKey(state.code);
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId} data-code={state.code}>
      {key !== undefined && t.has(key) ? t(key) : state.message}
    </p>
  );
}

/** The first message for a control, whichever API path it came under. */
export function errorAt(
  state: ActionResult<unknown> | undefined,
  control: string,
): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => controlOf(error.path) === control)?.message;
}

/** A message under a control that has no `error` prop of its own. */
export function FieldAlert({
  message,
}: {
  readonly message: string | undefined;
}): React.JSX.Element | null {
  if (message === undefined) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {message}
    </p>
  );
}

export const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
