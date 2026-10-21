'use client';

/**
 * "Buying in store?" — a sponsored click's counter code (q987 · `ADS-3`;
 * ADR-144 §5; TASK-101p).
 *
 * Drawn only on a listing this tab reached from an organization's sponsored
 * link: the unit id `AdHandoff` remembered for the listing is the one asked
 * about, read through `useSyncExternalStore` because it lives in the URL and
 * `sessionStorage` (the server snapshot is none, so the server draws nothing). The code is
 * minted on press, not on arrival, so a visitor who never buys in store
 * mints nothing. The location's staff redeem it in the business console,
 * which credits the ad that brought the visitor — never the visitor.
 *
 * The code is set large and monospaced, grouped in fours, so it can be read
 * across a counter; its expiry is the unit's attribution window.
 */

import { useActionState, useSyncExternalStore } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { formatCounterCode, type AdCounterCode } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { counterCodeAction } from '@/actions/counter-code.actions';
import { FormError } from '@/components/forms/form-parts';
import { CSRF_FIELD } from '@/lib/csrf-field';

import { readAdHandoff } from './ad-handoff';
import { glassPanel } from '@/lib/glass';

export function CounterCode({
  businessId,
  csrf,
}: {
  readonly businessId: string;
  readonly csrf: string;
}): React.JSX.Element | null {
  const t = useTranslations('ads.counter');
  const format = useFormatter();
  // The browser's storage, read after hydration: the server draws nothing.
  const unitId = useSyncExternalStore(
    subscribeNever,
    () => readAdHandoff(businessId),
    () => undefined,
  );
  const [state, action, pending] = useActionState<
    ActionResult<AdCounterCode> | undefined,
    FormData
  >(counterCodeAction, IDLE);

  if (unitId === undefined) return null;

  return (
    <section
      aria-labelledby="counter-code-heading"
      className={glassPanel('flex flex-col gap-2 p-4')}
      data-testid="counter-code"
    >
      <h2 id="counter-code-heading" className="text-sm font-semibold">
        {t('heading')}
      </h2>
      {state?.ok === true ? (
        <>
          <p
            className="font-mono text-3xl tracking-widest tabular-nums"
            aria-label={t('codeLabel', { code: state.data.code.split('').join(' ') })}
            data-testid="counter-code-value"
          >
            {formatCounterCode(state.data.code)}
          </p>
          <p className="text-sm text-foreground-muted">
            {t('validUntil', {
              when: format.dateTime(new Date(state.data.expiresAt), {
                dateStyle: 'medium',
                timeStyle: 'short',
              }),
            })}
          </p>
        </>
      ) : (
        <form action={action} className="flex flex-col gap-2">
          <input type="hidden" name={CSRF_FIELD} value={csrf} />
          <input type="hidden" name="unitId" value={unitId} />
          <p className="text-sm text-foreground-muted">{t('explain')}</p>
          {state?.ok === false ? <FormError result={state} /> : null}
          <div>
            <Button type="submit" variant="secondary" loading={pending}>
              {t('show')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Nothing announces a change: the id is set by arriving, which renders anew. */
function subscribeNever(): () => void {
  return () => undefined;
}
