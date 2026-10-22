'use client';

/**
 * Membership dues on a group page — feature map §14 row 7, "Pay" (`RSVP-5`;
 * TASK-103c; ADR-150).
 *
 * ## What is drawn, and from what
 *
 * Every control comes from `memberDuesActions` in `@jeiger/contracts` — the
 * transition table the service asks under its row lock, and the decision the
 * phone draws from too — so a button appears exactly where the press would be
 * taken. Every figure is the API's: the plan's amount, and `price`, which is
 * one period **for this member** with the `dues_fee` resolved on top. Joining
 * charges at once, so the total is on the button before anybody presses it.
 *
 * ## Three ways a payment ends
 *
 * 1. **At once.** A trial charges nothing; a saved card that needs nothing
 *    more settles on the spot. The panel says so and refreshes.
 * 2. **3-D Secure.** The API charged the saved card on-session and the bank
 *    wants the member: the dues come back `pending` with a client secret, and
 *    `stripe.handleNextAction` shows the bank's challenge. The card is already
 *    on the intent, so there is no card form — `PaymentElement` would ask for
 *    one again. The group read settles the payment on the way, so a refresh is
 *    what shows it paid (P86b's wallet rule).
 * 3. **No saved card.** Renewals are off-session, so joining needs one
 *    (q1032). The refusal `dues_no_saved_method` is what opens the card step —
 *    a SetupIntent confirmed in Stripe's own iframe, then the same press again
 *    with a **new** key, after the API has re-read the card from Stripe. The
 *    plan checkout's arrangement (TASK-094a).
 *
 * Cancelling needs no card and no plan: a switch turned off must never strand
 * somebody who is paying (the P85d rule).
 */

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { lazy, Suspense, useActionState, useRef } from 'react';
import { Badge, Button, cardVariants, cn, formatMoney } from '@jeiger/ui';
import {
  memberDuesActions,
  type DuesPaymentResult,
  type GroupDuesView,
  type MemberDues,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { cancelDues, payDues, subscribeDues } from '@/actions/giving.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { DUES_REFUSALS, duesDoneKey, type DuesPayKind } from '@/lib/giving-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

export interface DuesPanelProps {
  readonly csrf: string;
  readonly groupId: string;
  readonly slug: string;
  readonly view: GroupDuesView;
  readonly locale: string;
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
}

/*
 * The Stripe steps, loaded only when one is drawn. Importing `@stripe/stripe-js`
 * injects Stripe.js into the page as a side effect, and this panel is on every
 * signed-in view of a group that takes dues; almost none of them ever needs a
 * challenge or a card form.
 */
const DuesChallenge = lazy(async () => ({
  default: (await import('@/components/groups/dues-stripe-steps')).DuesChallenge,
}));
const DuesAddCard = lazy(async () => ({
  default: (await import('@/components/groups/dues-stripe-steps')).DuesAddCard,
}));

export function DuesPanel(props: DuesPanelProps): React.JSX.Element | null {
  const { view, locale } = props;
  const t = useTranslations('giving.dues');
  const { plan, mine, price } = view;
  if (plan === null && mine === null) return null;

  const actions = memberDuesActions(view);
  const money = (minor: number, currency: string): string => formatMoney(minor, currency, locale);
  const day = (iso: string | null): string =>
    iso === null
      ? ''
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));
  const trial = view.trialAvailable && plan !== null && plan.trialDays > 0;
  const total = price === null ? null : money(price.totalMinor, price.currency);

  return (
    <section
      aria-labelledby="dues-heading"
      className={cn(cardVariants({ variant: 'glass' }), 'flex max-w-3xl flex-col gap-3 p-6')}
      data-testid="dues-panel"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="dues-heading" className="type-h3">
          {t('heading')}
        </h2>
        {mine === null || mine.status === 'cancelled' ? null : (
          <Badge size="sm" data-testid="dues-status">
            {t(`badge.${mine.status}`)}
          </Badge>
        )}
      </div>

      {plan === null || plan.status !== 'active' ? (
        <p className="text-sm text-foreground-muted">{t('retired')}</p>
      ) : (
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-medium tabular-nums" data-testid="dues-price">
            {t(`per.${plan.interval}`, { amount: money(plan.amountMinor, plan.currency) })}
          </p>
          {price === null ? null : price.feeExempt ? (
            <p className="text-foreground-muted" data-testid="dues-fee">
              {t('feeExempt')}
            </p>
          ) : price.feeMinor === 0 ? null : (
            <p className="text-foreground-muted tabular-nums" data-testid="dues-fee">
              {t('fee', { fee: money(price.feeMinor, price.currency), total: total ?? '' })}
            </p>
          )}
          {trial && actions.includes('join') ? (
            <p data-testid="dues-trial">{t('trial', { days: plan.trialDays })}</p>
          ) : null}
        </div>
      )}

      {mine === null ? null : <MineStatus mine={mine} day={day} money={money} />}

      {actions.includes('join') ? (
        price === null ? (
          <p className="text-sm text-foreground-muted">{t('unpriced')}</p>
        ) : (
          <PayFlow
            {...props}
            kind="join"
            label={trial ? t('action.joinTrial') : t('action.join', { total: total ?? '' })}
            note={trial ? t('trialNote') : t('renewNote', { total: total ?? '' })}
          />
        )
      ) : null}

      {actions.includes('resume') ? (
        <PayFlow {...props} kind="join" label={t('action.resume')} note={undefined} />
      ) : null}

      {actions.includes('pay') && mine?.openCharge != null ? (
        <PayFlow
          {...props}
          kind="pay"
          label={t('action.pay', {
            total:
              mine.status === 'lapsed' && price !== null
                ? (total ?? '')
                : money(mine.openCharge.totalMinor, mine.openCharge.currency),
          })}
          note={undefined}
        />
      ) : null}

      {actions.includes('cancel') ? <CancelForm {...props} /> : null}
    </section>
  );
}

function MineStatus({
  mine,
  day,
  money,
}: {
  readonly mine: MemberDues;
  readonly day: (iso: string | null) => string;
  readonly money: (minor: number, currency: string) => string;
}): React.JSX.Element {
  const t = useTranslations('giving.dues');
  let line: string;
  if (mine.cancelAtPeriodEnd && mine.currentPeriodEnd !== null) {
    line = t('status.endsAt', { date: day(mine.currentPeriodEnd) });
  } else if (mine.status === 'trialing') {
    line = t('status.trialing', { date: day(mine.trialEndsAt) });
  } else if (mine.status === 'active') {
    line = t('status.active', { date: day(mine.currentPeriodEnd) });
  } else if (mine.status === 'past_due') {
    const retry = mine.openCharge?.nextRetryAt ?? null;
    line = retry === null ? t('status.pastDueNoRetry') : t('status.past_due', { date: day(retry) });
  } else {
    line = t(`status.${mine.status}`);
  }
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="dues-mine">
      <p>{line}</p>
      {mine.openCharge === null || mine.status === 'pending' ? null : (
        <p className="font-medium tabular-nums" data-testid="dues-owed">
          {t('owed', { total: money(mine.openCharge.totalMinor, mine.openCharge.currency) })}
        </p>
      )}
    </div>
  );
}

function PayFlow(
  props: DuesPanelProps & {
    readonly kind: DuesPayKind;
    readonly label: string;
    readonly note: string | undefined;
  },
): React.JSX.Element {
  const t = useTranslations('giving.dues');
  const tRefused = useTranslations('giving.refused');
  const router = useRouter();
  /** One key per decision: kept across a retry of this press. */
  const key = useRef<string | null>(null);
  const wasResume = props.kind === 'join' && props.view.mine?.cancelAtPeriodEnd === true;
  const [result, dispatch, pending] = useActionState<
    ActionResult<DuesPaymentResult> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    const outcome = await (props.kind === 'pay' ? payDues : subscribeDues)(previous, form);
    if (outcome.ok && !needsChallenge(outcome.data)) router.refresh();
    return outcome;
  }, IDLE);

  if (result?.ok === true) {
    if (needsChallenge(result.data) && result.data.clientSecret !== null) {
      return props.publishableKey === undefined ? (
        <p className="text-sm text-foreground-muted">{t('noStripe')}</p>
      ) : (
        <Suspense fallback={null}>
          <DuesChallenge
            publishableKey={props.publishableKey}
            clientSecret={result.data.clientSecret}
          />
        </Suspense>
      );
    }
    return (
      <output className="block text-sm" data-testid="dues-done">
        {t(duesDoneKey(props.kind, wasResume, result.data))}
      </output>
    );
  }

  if (result?.ok === false && result.code === 'dues_no_saved_method') {
    return (
      <Suspense fallback={null}>
        <DuesAddCard
          csrf={props.csrf}
          groupId={props.groupId}
          slug={props.slug}
          publishableKey={props.publishableKey}
          kind={props.kind}
        />
      </Suspense>
    );
  }

  return (
    <form action={dispatch} className="flex flex-col gap-2" data-testid={`dues-${props.kind}-form`}>
      <CsrfField token={props.csrf} />
      <input type="hidden" name="groupId" value={props.groupId} />
      <input type="hidden" name="slug" value={props.slug} />
      {props.note === undefined ? null : (
        <p className="text-sm text-foreground-muted">{props.note}</p>
      )}
      <Button
        type="submit"
        loading={pending}
        className="self-start"
        data-testid={`dues-${props.kind}`}
      >
        {props.label}
      </Button>
      {result?.ok === false ? (
        isKnownRefusal(DUES_REFUSALS, result.code) ? (
          <p role="alert" className="text-sm text-danger" data-testid="dues-refusal">
            {tRefused(result.code ?? '')}
          </p>
        ) : (
          <FormError result={result} />
        )
      ) : null}
    </form>
  );
}

/** A first payment the bank still has to approve: dues `pending`, with a secret to finish. */
function needsChallenge(result: DuesPaymentResult): boolean {
  return result.dues.status === 'pending' && result.clientSecret !== null;
}

function CancelForm(props: DuesPanelProps): React.JSX.Element {
  const t = useTranslations('giving.dues');
  const router = useRouter();
  const [result, dispatch, pending] = useActionState<
    ActionResult<MemberDues> | undefined,
    FormData
  >(async (previous, form) => {
    const outcome = await cancelDues(previous, form);
    if (outcome.ok) router.refresh();
    return outcome;
  }, IDLE);

  if (result?.ok === true) {
    return (
      <output className="block text-sm" data-testid="dues-cancelled">
        {t('done.cancelled')}
      </output>
    );
  }
  return (
    <form
      action={dispatch}
      className="flex flex-col gap-2 border-t border-border pt-3"
      data-testid="dues-cancel-form"
    >
      <CsrfField token={props.csrf} />
      <input type="hidden" name="groupId" value={props.groupId} />
      <input type="hidden" name="slug" value={props.slug} />
      <p className="text-xs text-foreground-muted">{t('cancelNote')}</p>
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        loading={pending}
        className="self-start"
        data-testid="dues-cancel"
      >
        {t('action.cancel')}
      </Button>
      <FormError result={result} />
    </form>
  );
}
