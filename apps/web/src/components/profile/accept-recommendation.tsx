'use client';

/**
 * The one button on a recommendation link (`PROF-6`; P87e).
 *
 * Pressing it is what **spends** the link and what discloses which account it
 * names — the read before it answered two display names and nothing else. So
 * this is a form rather than a link: it carries the CSRF token and the
 * recommendation token in its body, and it is the only thing on the page that
 * changes anything.
 *
 * Its success `redirect()`s to the profile, so there is no success state to
 * render here and no "Accepted." that would paint for a moment and be replaced
 * (P83d's third answer to "a form whose success removes it": nothing at all,
 * because the thing itself arrives).
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { acceptRecommendation } from '@/actions/recommendation.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { isKnownRefusal } from '@/lib/refusal-copy';
import { RECOMMENDATION_LINK_CODES } from '@/lib/recommendation-view';

export function AcceptRecommendation({
  csrf,
  token,
  name,
}: {
  readonly csrf: string;
  readonly token: string;
  /** Who the link is about, for the button's own words. */
  readonly name: string;
}): React.JSX.Element {
  const t = useTranslations('profile.recommendation');
  const [result, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    acceptRecommendation,
    IDLE,
  );

  return (
    <form action={action} className="flex flex-col gap-2" data-testid="accept-recommendation">
      <CsrfField token={csrf} />
      <input type="hidden" name="t" value={token} />
      <Button type="submit" loading={pending} data-testid="accept-button">
        {t('accept', { name })}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('profile.recommendation');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(RECOMMENDATION_LINK_CODES, result.code)) return <FormError result={result} />;
  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
    >
      {t(`ends.${result.code ?? ''}`)}
    </p>
  );
}
