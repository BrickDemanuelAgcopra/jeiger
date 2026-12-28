'use client';

/**
 * "Show code" on a received gift (P76 · `HOME-5`; ADR-084 §3).
 *
 * The API stores only a hash, so showing a code means **issuing a fresh one**,
 * which retires the one in the email or text. The page says so before the
 * button is pressed, not after. The code is held in this component's state
 * only — never a URL, a cache or storage — and is gone on reload, when a new
 * one can be issued.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { GiftCodeReveal } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { revealGiftCode } from '@/actions/gift.actions';
import { QrCode } from '@/components/events/attendee-code';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { glassPanel } from '@/lib/glass';

export function RevealCode({
  csrf,
  giftId,
}: {
  readonly csrf: string;
  readonly giftId: string;
}): React.JSX.Element {
  const t = useTranslations('gifts.received');
  const [state, action, pending] = useActionState<
    ActionResult<GiftCodeReveal> | undefined,
    FormData
  >(revealGiftCode, IDLE);

  return (
    <div className="flex flex-col gap-3">
      {state?.ok === true ? (
        <div className={glassPanel('p-4 text-center')}>
          <p className="type-label">{t('codeLabel')}</p>
          <p className="font-mono text-2xl tracking-widest" data-testid="gift-code">
            {state.data.code}
          </p>
          {/* What a business scans at its counter (TASK-312); it can type the characters too. */}
          <QrCode
            value={state.data.code}
            label={t('codeLabel')}
            className="mx-auto mt-3 h-48 w-48 rounded-md bg-white p-3"
          />
        </div>
      ) : (
        <p className="type-body-sm text-foreground-muted">{t('codeWarning')}</p>
      )}
      <FormError result={state} />
      <form action={action}>
        <CsrfField token={csrf} />
        <input type="hidden" name="giftId" value={giftId} />
        <Button
          type="submit"
          variant={state?.ok === true ? 'secondary' : 'primary'}
          loading={pending}
        >
          {state?.ok === true ? t('newCode') : t('showCode')}
        </Button>
      </form>
    </div>
  );
}
