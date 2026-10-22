/**
 * `/plans` — the consumer plan screen (TASK-094a · `PLAN-1`, `PLAN-3`, `PAY-1`;
 * feature map §29 "consumer plans", §39 "Pay-to-remove-ads conversion").
 *
 * Where every upgrade prompt on the web leads: the `UpgradeNotice` a `plan`
 * denial draws, the "Remove ads" link beside an ad slot (`?promptId=`), and
 * Settings. Public, because a price list is read before deciding to register
 * and `GET /plans` is `@Public()`; the checkout asks for a session itself.
 *
 * ## What the page decides, and what it does not
 *
 * Every price is the API's quote for this request (the edge's country, the web
 * platform), drawn as it arrives. Which control each card offers is
 * `planControlOf` over the plan's own fields and the viewer's live
 * subscription — never a plan's name or slug (CLAUDE.md). There is no feature
 * comparison: `GET /plans` carries no entitlement matrix (its header says why),
 * so a card names the plan, its description and its price, and PRD §12 q838
 * records the comparison as needing that route to grow first.
 *
 * ## The two query values
 *
 * `?plan=` highlights one card (a denial's `upgradePath` is a plan id) and
 * `?promptId=` is carried into every checkout form as `adPromptId`. Both are
 * validated against their shapes and dropped otherwise, and `?done=` is a
 * closed list — no query value is ever rendered as text.
 */

import type { Metadata } from 'next';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { plansPath, type PublicPlan } from '@jeiger/contracts';

import { FormSuccess } from '@/components/forms/form-parts';
import { CancelPanel, PlanControlPanel } from '@/components/plans/plan-checkout';
import {
  adPromptOf,
  highlightedPlanOf,
  liveOf,
  planControlOf,
  planOutcomeOf,
} from '@/lib/plan-view';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { planScreen } from '@/lib/server/plans';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('plans');
  return { title: t('title') };
}

export default async function PlansPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const [t, locale, format, csrf, data] = await Promise.all([
    getTranslations('plans'),
    getLocale(),
    getFormatter(),
    csrfToken(),
    planScreen(),
  ]);

  const outcome = planOutcomeOf(query['done']);
  const highlighted = highlightedPlanOf(query['plan']);
  const adPromptId = adPromptOf(query['promptId']);
  const returnTo = plansPath({
    ...(highlighted === undefined ? {} : { planId: highlighted }),
    ...(adPromptId === undefined ? {} : { promptId: adPromptId }),
  });
  const { live, cancellable } = liveOf(data.subscriptions ?? []);
  const livePlan = data.plans?.find((plan) => plan.id === live?.planId);

  const priceOf = (plan: PublicPlan): string => {
    if (plan.price === null) return t('price.free');
    const amount = formatMoney(plan.price.amount, plan.price.currency, locale);
    return t(`price.${plan.interval}`, { amount });
  };

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body text-foreground-muted">{t('intro')}</p>
      </header>

      {outcome === undefined ? null : <FormSuccess>{t(`outcome.${outcome}`)}</FormSuccess>}

      {adPromptId === undefined ? null : (
        <p className="text-sm text-foreground-muted" data-testid="plan-ad-note">
          {t('adPromptNote')}
        </p>
      )}

      {live === undefined ? null : (
        <section
          aria-labelledby="current-heading"
          className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}
        >
          <h2 id="current-heading" className="type-h3">
            {t('current.heading')}
          </h2>
          <p className="text-sm" data-testid="plan-live">
            {t('current.summary', {
              plan: livePlan?.name ?? t('current.unknownPlan'),
              status: t(`status.${live.status}`),
            })}
          </p>
          {live.currentPeriodEnd === null || live.perpetual ? null : (
            <p className="text-sm text-foreground-muted">
              {t(live.cancelAtPeriodEnd ? 'current.endsOn' : 'current.renewsOn', {
                date: format.dateTime(new Date(live.currentPeriodEnd), { dateStyle: 'long' }),
              })}
            </p>
          )}
          {live.store === 'web' ? null : (
            <p className="text-sm text-foreground-muted">{t(`current.store.${live.store}`)}</p>
          )}
        </section>
      )}

      {data.subscriptions === null && data.signedIn ? (
        // "You have no plan" drawn over a read that failed would offer a second one.
        <p role="alert" className="text-sm text-danger">
          {t('subscriptionsFailed')}
        </p>
      ) : data.plans === null ? (
        <p role="alert" className="text-sm text-danger">
          {t('loadFailed')}
        </p>
      ) : data.plans.length === 0 ? (
        <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('empty')}</p>
      ) : (
        <section aria-labelledby="plans-heading" className="flex flex-col gap-3">
          <h2 id="plans-heading" className="sr-only">
            {t('listHeading')}
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {data.plans.map((plan) => {
              const control = planControlOf(plan, live, data.signedIn);
              return (
                <li
                  key={plan.id}
                  id={`plan-${plan.id}`}
                  data-testid="plan-card"
                  data-plan-id={plan.id}
                  className={glassPanel(
                    'flex flex-col gap-3 p-4',
                    highlighted === plan.id && 'ring-2 ring-ring',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="type-title">{plan.name}</h3>
                    {highlighted === plan.id ? <Badge>{t('suggested')}</Badge> : null}
                  </div>
                  <p className="type-h3" data-testid="plan-price">
                    {priceOf(plan)}
                  </p>
                  {plan.description === null ? null : (
                    <p className="text-sm text-foreground-muted">{plan.description}</p>
                  )}
                  {plan.trialDays > 0 ? (
                    <p className="text-sm">{t('trial', { days: plan.trialDays })}</p>
                  ) : null}
                  {plan.introOffer === null ? null : (
                    <p className="text-sm">
                      {t('intro_offer', {
                        amount: formatMoney(
                          plan.introOffer.price.amount,
                          plan.introOffer.price.currency,
                          locale,
                        ),
                        periods: plan.introOffer.periods,
                      })}
                    </p>
                  )}
                  <div className="mt-auto">
                    <PlanControlPanel
                      control={control}
                      planId={plan.id}
                      planName={plan.name}
                      subscriptionId={live?.id}
                      csrf={csrf}
                      signedIn={data.signedIn}
                      publishableKey={stripePublishableKey()}
                      adPromptId={adPromptId}
                      returnTo={returnTo}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {live === undefined || !cancellable ? null : (
        <section
          aria-labelledby="cancel-heading"
          className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
        >
          <h2 id="cancel-heading" className="type-h3">
            {t('cancel.heading')}
          </h2>
          <p className="text-sm text-foreground-muted">{t('cancel.hint')}</p>
          <CancelPanel csrf={csrf} subscriptionId={live.id} />
        </section>
      )}
    </div>
  );
}
