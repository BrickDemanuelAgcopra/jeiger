'use client';

/**
 * Share, withdraw or delete a greeting card (TASK-176 · `EVT-17`; PRD §12
 * q1285). Sharing screens the text first; a refusal is the API's sentence.
 * The link is answered once — it is shown here to copy, and only its hash is
 * kept, so a lost link is replaced by sharing again (which ends the old one).
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { GreetingCardStatus } from '@jeiger/contracts';
import { Button } from '@jeiger/ui';

import {
  deleteGreetingCard,
  shareGreetingCard,
  withdrawGreetingCard,
} from '@/actions/greeting-card.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export function GreetingCardShare({
  csrf,
  cardId,
  status,
}: {
  readonly csrf: string;
  readonly cardId: string;
  readonly status: GreetingCardStatus;
}): React.JSX.Element {
  const t = useTranslations('cards');
  const router = useRouter();
  const id = useId();
  const [shared, share, sharing] = useActionState(shareGreetingCard, undefined);
  const [withdrawn, withdraw, withdrawing] = useActionState(withdrawGreetingCard, undefined);
  const [deleted, remove, removing] = useActionState(deleteGreetingCard, undefined);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (shared?.ok !== true) return;
    navigator.clipboard
      ?.writeText(shared.data.url)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
    router.refresh();
  }, [shared, router]);
  useEffect(() => {
    if (withdrawn?.ok === true) router.refresh();
  }, [withdrawn, router]);

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby={`${id}-heading`}
      data-testid="greeting-card-share"
    >
      <h2 id={`${id}-heading`} className="type-title">
        {t('shareHeading')}
      </h2>
      <p className="text-sm text-foreground-muted">{t(`statusLine.${status}`)}</p>
      <div className="flex flex-wrap gap-2">
        <form action={share}>
          <CsrfField token={csrf} />
          <input type="hidden" name="id" value={cardId} />
          <Button type="submit" loading={sharing}>
            {status === 'shared' ? t('shareAgain') : t('share')}
          </Button>
        </form>
        {status === 'shared' ? (
          <form action={withdraw}>
            <CsrfField token={csrf} />
            <input type="hidden" name="id" value={cardId} />
            <Button type="submit" variant="secondary" loading={withdrawing}>
              {t('withdraw')}
            </Button>
          </form>
        ) : null}
        <form action={remove}>
          <CsrfField token={csrf} />
          <input type="hidden" name="id" value={cardId} />
          <Button type="submit" variant="ghost" loading={removing}>
            {t('delete')}
          </Button>
        </form>
      </div>
      {shared?.ok === true ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-link`} className="text-sm">
            {copied ? t('linkCopied') : t('linkLabel')}
          </label>
          <input
            id={`${id}-link`}
            readOnly
            value={shared.data.url}
            className="rounded-md border border-border bg-surface px-2 py-1 text-sm"
            onFocus={(focus) => focus.currentTarget.select()}
          />
          <p className="text-xs text-foreground-muted">{t('linkHint')}</p>
        </div>
      ) : null}
      <FormError result={shared} />
      <FormError result={withdrawn} />
      <FormError result={deleted} />
    </section>
  );
}
