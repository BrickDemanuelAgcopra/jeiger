'use client';

/**
 * The pieces every Developer form shares (P93c): a refusal worded from
 * `developer.refusals.*` (and `access_denied` by the step it carries), and
 * the field error a control shows.
 *
 * A refusal whose code this portal has no sentence for keeps the API's own
 * message, because a wording invented for an unrecognised code is a guess
 * about what went wrong. A webhook URL refused for where it points is worded
 * from `developer.webhooks.urlRefusals.*`, with the API's sentence otherwise.
 */

import { useTranslations } from 'next-intl';
import type { ApiOwnerType } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { controlOf } from '@/lib/developer-form';
import { accessKey, developerRefusalKey, urlRefusalKey } from '@/lib/developer-view';

export function DeveloperRefusal({
  state,
  ownerType,
  testId = 'developer-refusal',
}: {
  readonly state: ActionResult<unknown> | undefined;
  /** Whose plan an `access_denied` is about — a listing owner's or a network founder's. */
  readonly ownerType: ApiOwnerType;
  readonly testId?: string;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (state === undefined || state.ok) return null;
  const key =
    state.code === 'access_denied'
      ? accessKey(state.details?.['denied'], ownerType)
      : developerRefusalKey(state.code);
  const text = key !== undefined && t.has(key) ? t(key) : state.message;
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId} data-code={state.code}>
      {text}
    </p>
  );
}

/**
 * The message for one control, whichever path it came under (`scopes.1` is
 * the scope boxes) — worded from this portal's catalogue when its code is one
 * it knows, the API's or schema's own sentence otherwise.
 */
export function useFieldError(
  state: ActionResult<unknown> | undefined,
): (control: string) => string | undefined {
  const t = useTranslations();
  return (control) => {
    if (state === undefined || state.ok) return undefined;
    const error = state.fieldErrors.find((entry) => controlOf(entry.path) === control);
    if (error === undefined) return undefined;
    const key =
      control === 'url'
        ? urlRefusalKey(error.code)
        : error.code === 'not_in_plan'
          ? 'developer.credentials.notInPlan'
          : undefined;
    return key !== undefined && t.has(key) ? t(key) : error.message;
  };
}

/** A message under a group of controls that has no `error` prop of its own. */
export function FieldAlert({
  message,
  testId,
}: {
  readonly message: string | undefined;
  readonly testId?: string;
}): React.JSX.Element | null {
  if (message === undefined) return null;
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId}>
      {message}
    </p>
  );
}

export const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
