'use client';

/**
 * The counter's redeem form (P76 · `HOME-5`). The customer shows a code; the
 * form sends it and says what happened in words a person at a till can act
 * on: redeemed (and whether this business has been paid), or why not.
 *
 * `autoComplete="off"` and no `defaultValue` after a submit: a redeemed code
 * left in the field is a code the next customer can read off the screen.
 */

import { useActionState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import { giftItemName, type BusinessGift } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { redeemGiftAction } from '@/actions/gift.actions';
import { FormMessage } from '@/components/form-message';

export function RedeemForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('gifts');
  const locale = useLocale();
  const [state, action, pending] = useActionState<ActionResult<BusinessGift> | undefined, FormData>(
    redeemGiftAction,
    IDLE,
  );

  return (
    <form action={action} className="flex flex-col gap-3" data-testid="gift-redeem-form">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Input
        key={state?.ok === true ? state.data.id : 'code'}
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
        <output className="block text-sm text-success" data-testid="gift-redeemed">
          {t(state.data.payoutStatus === 'paid' ? 'redeemedPaid' : 'redeemedPayoutPending', {
            product: giftItemName(state.data),
            payout: formatMoney(state.data.payout, state.data.currency, locale),
          })}
        </output>
      ) : (
        <FormMessage state={state} />
      )}
      <div>
        <Button type="submit" loading={pending}>
          {t('redeem')}
        </Button>
      </div>
    </form>
  );
}
