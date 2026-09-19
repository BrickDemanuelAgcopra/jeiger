'use client';

/** "Cancel and refund" on a sent, unredeemed gift (P76 · `HOME-5` refund policy). */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { cancelGift } from '@/actions/gift.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export function CancelGift({
  csrf,
  giftId,
  productName,
}: {
  readonly csrf: string;
  readonly giftId: string;
  readonly productName: string;
}): React.JSX.Element {
  const t = useTranslations('gifts.sent');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    cancelGift,
    IDLE,
  );
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <CsrfField token={csrf} />
      <input type="hidden" name="giftId" value={giftId} />
      <FormError result={state} />
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        loading={pending}
        aria-label={t('cancelLabel', { product: productName })}
      >
        {t('cancel')}
      </Button>
    </form>
  );
}
