'use client';

/**
 * The till's second code (q987 · TASK-101p): a sponsored offer's counter code.
 * The customer shows it on the listing they reached from an ad; redeeming it
 * tells the advertiser the ad brought them in. Nothing is handed over because
 * of it, so the answer says only whether it counted.
 *
 * `autoComplete="off"`, and the box is uncontrolled so React resets the form
 * once its action has run — the gift form's reasoning: a code left on the
 * screen is one the next customer can read.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { AdConversionReceipt } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { redeemCounterCodeAction } from '@/actions/counter-code.actions';
import { AdsRefusal } from '@/components/ads/ads-parts';

export function CounterRedeemForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('gifts.counter');
  const [state, action, pending] = useActionState<
    ActionResult<AdConversionReceipt> | undefined,
    FormData
  >(redeemCounterCodeAction, IDLE);
  return (
    <form action={action} className="flex flex-col gap-3" data-testid="counter-redeem-form">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Input
        name="code"
        label={t('codeLabel')}
        hint={t('codeHint')}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        mono
        required
      />
      {state?.ok === true ? (
        <output className="block text-sm text-success" data-testid="counter-redeemed">
          {t(state.data.status === 'attributed' ? 'attributed' : 'duplicate')}
        </output>
      ) : (
        <AdsRefusal state={state} testId="counter-refusal" />
      )}
      <div>
        <Button type="submit" variant="secondary" loading={pending}>
          {t('redeem')}
        </Button>
      </div>
    </form>
  );
}
