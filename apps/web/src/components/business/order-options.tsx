'use client';

/**
 * The Order panel's buttons (`RST-3`; P98c · TASK-098c) — one per ordering link
 * the restaurant offers, because a guest ordering delivery and one ordering
 * catering are going to different places.
 *
 * A tap asks the `orderFrom` Server Action, which records the referral and
 * answers the provider's `https:` URL; the browser then **leaves JEIGER for
 * it in this tab**. Not `window.open`: a window opened after an `await` is a
 * popup every browser blocks, and opening a blank one first to fill it later
 * leaves an empty tab behind whenever the tap is refused.
 *
 * A refusal — the link was stopped, the provider switched off, the flag went
 * off since the page was drawn — is the API's sentence under the buttons, and
 * nothing was ordered.
 */

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon } from '@jeiger/ui';
import type { OrderingMode, PublicOrdering } from '@jeiger/contracts';

import { orderFrom } from '@/actions/ordering.actions';
import { CSRF_FIELD } from '@/lib/csrf-field';
import { leaveFor } from '@/lib/leave-for';
import { FeedStatus } from '@/components/feed/feed-status';

export interface OrderOptionsProps {
  readonly csrf: string;
  readonly businessId: string;
  readonly options: PublicOrdering['options'];
}

/** The message key for each mode's button. Total, so a new mode must state one. */
const LABELS = {
  delivery: 'orderDelivery',
  takeout: 'orderTakeout',
  catering: 'orderCatering',
} as const satisfies Record<OrderingMode, string>;

export function OrderOptions({ csrf, businessId, options }: OrderOptionsProps): React.JSX.Element {
  const t = useTranslations('business.menu');
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();

  function order(linkId: string): void {
    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('businessId', businessId);
    form.set('linkId', linkId);

    setError('');
    startTransition(async () => {
      const outcome = await orderFrom(undefined, form);
      if (outcome.ok) {
        leaveFor(outcome.data.url);
        return;
      }
      setError(outcome.message);
    });
  }

  /*
   * Two links in one mode (two delivery providers) would read as two identical
   * buttons, so a repeated mode names its provider. `direct` is the
   * restaurant's own page and is never named.
   */
  const modeCount = new Map<OrderingMode, number>();
  for (const option of options) modeCount.set(option.mode, (modeCount.get(option.mode) ?? 0) + 1);

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-wrap gap-2">
        {options.map((option) => (
          <li key={option.linkId}>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={pending}
              onClick={() => order(option.linkId)}
            >
              <Icon name="shopping-bag" className="size-4" />
              {(modeCount.get(option.mode) ?? 0) > 1 && option.provider !== 'direct'
                ? t('orderVia', { mode: t(LABELS[option.mode]), provider: option.provider })
                : t(LABELS[option.mode])}
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-foreground-subtle">{t('orderLeaves')}</p>
      <FeedStatus message={error} tone="error" />
    </div>
  );
}
