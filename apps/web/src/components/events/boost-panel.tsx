'use client';

/**
 * The organizer's Event Boost panel (`EVT-10`; P87e, over P87a's API; ADR-106).
 *
 * Two steps, because the second needs an answer from the first — the
 * `GiftCheckout` arrangement, and for the same reason:
 *
 * 1. **What to buy** — a package, a headline and a call to action, and
 *    optionally a narrower audience. Submitting is {@link buyBoost}, which
 *    records the campaign and its charge and answers a Stripe client secret.
 *    The `Idempotency-Key` is minted **when the person commits** and reused if
 *    they retry the same package (P56), so a double-click is one boost.
 * 2. **Pay** — Stripe Elements in Stripe's own iframe, confirmed with
 *    `redirect: 'if_required'`. The card never touches this origin. Success
 *    here means *Stripe* took the payment; the boost enters review when the API
 *    hears so on its webhook, which is why the screen it lands on says the
 *    boost is being reviewed rather than that it is running.
 *
 * ## Narrowing the audience makes it smaller, and the screen says so
 *
 * `targetingMatches` **refuses a dimension the request cannot answer** — a
 * reader whose country and place the edge did not supply is not matched by a
 * geo-targeted campaign at all. So the two controls carry that sentence rather
 * than reading as free extra reach, and an untouched form sends no targeting
 * at all (an empty array and an absent key mean the same thing to the engine,
 * and sending empties would record a choice nobody made).
 *
 * Nothing here prices anything, picks a kind or decides who may buy: the
 * package arrives carrying the one price this request's country pays,
 * `PROMOTION_RULES` says an `event_boost` promotes an event, and
 * `assertOrganizerOwned` is the API's answer to "is this yours".
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useActionState, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Checkbox, Input, Select, formatMoney } from '@jeiger/ui';
import {
  AD_CTA_KEYS,
  boostIsCounted,
  campaignCancellableByBuyer,
  type AdCampaign,
  type AdPackage,
  type AdPromotionPurchaseResult,
} from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { IDLE, type ActionResult } from '@/actions/action-result';
import { buyBoost, cancelBoost } from '@/actions/boost.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { BOOST_REFUSALS, boostHref } from '@/lib/boost-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

let stripePromise: Promise<Stripe | null> | undefined;

function stripeFor(publishableKey: string): Promise<Stripe | null> {
  stripePromise ??= loadStripe(publishableKey);
  return stripePromise;
}

/** One of the event's topics, with the label the taxonomy gave it. */
export interface BoostInterest {
  readonly id: string;
  readonly label: string;
}

export function BoostPanel({
  csrf,
  eventId,
  eventTitle,
  packages,
  sellable,
  boosts,
  interests,
  locationId,
  publishableKey,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly eventTitle: string;
  /** The `event_boost` packages on sale here, each already priced for this request. */
  readonly packages: readonly AdPackage[];
  /**
   * Whether the feature is switched on here.
   *
   * The page resolves it from the flags and says so itself, so the form is
   * simply absent rather than drawing a second sentence beside the page's —
   * and the list below still renders, because cancelling a boost somebody
   * already paid for is never gated.
   */
  readonly sellable: boolean;
  /** This event's boosts, newest first. */
  readonly boosts: readonly AdCampaign[];
  /** The event's own topics — "people interested in what this is about". */
  readonly interests: readonly BoostInterest[];
  /** The event's place, when it has one; the "near the event" control needs it. */
  readonly locationId: string | null;
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.boost');
  const router = useRouter();
  const [chosen, setChosen] = useState<string>(packages[0]?.id ?? '');
  /** One key per decision: kept across a retry of the same package, replaced when it changes. */
  const key = useRef<string | null>(null);
  const {
    result: bought,
    pending: buying,
    formProps: buyActionForm,
  } = useKeptForm<AdPromotionPurchaseResult>(
    async (previous, form) => {
      key.current ??= crypto.randomUUID();
      form.set('idempotencyKey', key.current);
      const outcome = await buyBoost(previous, form);
      if (outcome.ok && outcome.data.clientSecret === null) router.push(boughtPath(eventId));
      return outcome;
    },
    { resetOnSuccess: true },
  );

  const selected = packages.find((item) => item.id === chosen) ?? packages[0];
  const price = selected?.prices[0];
  const counted = boosts.filter((boost) => boostIsCounted(boost)).length;
  const running = counted > 0;

  const clientSecret = bought?.ok === true ? bought.data.clientSecret : null;

  return (
    <div className="flex flex-col gap-8" data-testid="boost-panel">
      <BoostList
        csrf={csrf}
        eventId={eventId}
        boosts={boosts}
        locale={locale}
        counted={counted}
        running={running}
      />

      {!sellable ? null : packages.length === 0 ? (
        <output
          className="block type-body-sm text-foreground-muted"
          data-testid="boost-no-packages"
        >
          {t('noPackages')}
        </output>
      ) : clientSecret !== null && publishableKey !== undefined ? (
        <section className={glassPanel({ className: 'gap-4' })} data-testid="boost-pay">
          <h2 className="type-h2">{t('payHeading')}</h2>
          <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret }}>
            <ConfirmPayment
              eventId={eventId}
              total={formatMoney(
                bought?.ok === true ? bought.data.amountMinor : 0,
                bought?.ok === true ? bought.data.currency : (price?.currency ?? 'USD'),
                locale,
              )}
            />
          </Elements>
        </section>
      ) : (
        <form {...buyActionForm} className="flex flex-col gap-5" data-testid="boost-form">
          <CsrfField token={csrf} />
          <input type="hidden" name="eventId" value={eventId} />

          <fieldset className="flex flex-col gap-2">
            <legend className="type-h2">{t('packageHeading')}</legend>
            <p className="type-body-sm text-foreground-muted">{t('packageHint')}</p>
            {packages.map((item) => (
              <label
                key={item.id}
                className="flex items-start gap-3 rounded-md border border-border px-3 py-2"
              >
                <input
                  type="radio"
                  name="packageId"
                  value={item.id}
                  checked={item.id === chosen}
                  onChange={() => setChosen(item.id)}
                  className="mt-1"
                  data-testid={`boost-package-${item.code}`}
                />
                <span className="flex flex-col">
                  <span className="font-medium">{item.name}</span>
                  {item.description === null ? null : (
                    <span className="type-body-sm text-foreground-muted">{item.description}</span>
                  )}
                  <span className="type-body-sm text-foreground">
                    {item.prices[0] === undefined
                      ? t('notPriced')
                      : t('priceFor', {
                          price: formatMoney(
                            item.prices[0].amountMinor,
                            item.prices[0].currency,
                            locale,
                          ),
                          days: item.durationDays,
                        })}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="type-h2">{t('creativeHeading')}</legend>
            <Input
              name="headline"
              label={t('headline')}
              defaultValue={eventTitle}
              maxLength={60}
              required
              error={errorFor(bought, 'creative.headline')}
              data-testid="boost-headline"
            />
            <Input
              name="body"
              label={t('body')}
              hint={t('bodyHint')}
              maxLength={140}
              error={errorFor(bought, 'creative.body')}
              data-testid="boost-body"
            />
            <Select
              name="cta"
              label={t('cta')}
              defaultValue="view"
              options={AD_CTA_KEYS.map((value) => ({ value, label: t(`ctas.${value}`) }))}
              data-testid="boost-cta"
            />
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="type-h2">{t('audienceHeading')}</legend>
            <p className="type-body-sm text-foreground-muted">{t('audienceHint')}</p>
            {locationId === null ? (
              <p className="type-body-sm text-foreground-muted" data-testid="boost-no-place">
                {t('noPlace')}
              </p>
            ) : (
              <Checkbox
                name="locationIds"
                value={locationId}
                label={t('nearEvent')}
                description={t('nearEventHint')}
                data-testid="boost-near"
              />
            )}
            {interests.length === 0 ? (
              <p className="type-body-sm text-foreground-muted" data-testid="boost-no-interests">
                {t('noInterests')}
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                <span className="type-body-sm text-foreground">{t('interests')}</span>
                {interests.map((interest) => (
                  <Checkbox
                    key={interest.id}
                    name="interests"
                    value={interest.id}
                    label={interest.label}
                    data-testid={`boost-interest-${interest.id}`}
                  />
                ))}
              </div>
            )}
          </fieldset>

          {/*
            A deployment with no Stripe key still shows **what a boost costs**
            and what it would say — the form is a price list as much as it is a
            purchase — and only the button is refused. `GiftCheckout` answers
            this state by replacing the whole form, which is right for a gift
            (there is nothing to read without the recipient) and wrong here.
          */}
          {publishableKey === undefined ? (
            <output
              className="block type-body-sm text-foreground-muted"
              data-testid="boost-no-stripe"
            >
              {t('noStripe')}
            </output>
          ) : null}
          <Refusal result={bought} />
          <Button
            type="submit"
            loading={buying}
            disabled={publishableKey === undefined}
            data-testid="boost-buy"
          >
            {price === undefined
              ? t('buy')
              : t('buyFor', { price: formatMoney(price.amountMinor, price.currency, locale) })}
          </Button>
          <p className="type-caption text-foreground-muted">{t('reviewNote')}</p>
        </form>
      )}
    </div>
  );
}

/** Where a bought boost lands: the same screen, saying what happens next. */
function boughtPath(eventId: string): string {
  return `${boostHref(eventId)}?bought=1`;
}

/**
 * This event's boosts and where each one stands.
 *
 * Cancel is drawn from the **transition table the service asks**
 * (`campaignCancellableByBuyer`), never a hand-written list of statuses — a
 * hand-written one agrees today and drifts on the next transition somebody
 * adds (P81b).
 */
function BoostList({
  csrf,
  eventId,
  boosts,
  locale,
  counted,
  running,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly boosts: readonly AdCampaign[];
  readonly locale: string;
  /** How many of them `ads.organizer_boosts_max` counts. */
  readonly counted: number;
  readonly running: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.boost');
  const [cancelled, cancelAction, cancelling] = useActionState<
    ActionResult<null> | undefined,
    FormData
  >(cancelBoost, IDLE);

  return (
    <section className={glassPanel({ className: 'gap-3' })}>
      <h2 className="type-h2">{t('yoursHeading')}</h2>
      {/*
        How many of this event's boosts the cap counts — and deliberately not
        what the cap is. `ads.organizer_boosts_max` is a region-scoped config
        row nothing in this app can read, and the API's own refusal carries the
        number when it matters (see `UNWORDED` in `lib/boost-view.ts`).
      */}
      {running ? (
        <p className="type-body-sm text-foreground-muted" data-testid="boost-count">
          {t('count', { counted })}
        </p>
      ) : null}
      {boosts.length === 0 ? (
        <p className="type-body-sm text-foreground-muted" data-testid="boost-none">
          {t('none')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('yoursHeading')}>
          {boosts.map((boost) => (
            <li
              key={boost.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
              data-testid="boost-row"
            >
              <span className="flex flex-col">
                <span className="font-medium">{boost.creative.headline}</span>
                <span className="type-caption text-foreground-muted">
                  {boost.priceMinor === null
                    ? boost.name
                    : `${boost.name} · ${formatMoney(boost.priceMinor, boost.currency, locale)}`}
                </span>
                {boost.statusNote === null ? null : (
                  <span className="type-caption text-foreground-muted">{boost.statusNote}</span>
                )}
              </span>
              <span className="flex items-center gap-3">
                <Badge size="sm" data-testid={`boost-status-${boost.id}`}>
                  {t(`statuses.${boost.status}`)}
                </Badge>
                {campaignCancellableByBuyer(boost.status) ? (
                  <form action={cancelAction}>
                    <CsrfField token={csrf} />
                    <input type="hidden" name="eventId" value={eventId} />
                    <input type="hidden" name="campaignId" value={boost.id} />
                    <Button
                      type="submit"
                      size="sm"
                      variant="secondary"
                      loading={cancelling}
                      data-testid={`boost-cancel-${boost.id}`}
                    >
                      {t('cancel')}
                    </Button>
                  </form>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Refusal result={cancelled} />
    </section>
  );
}

/** The API's reason, worded where this app knows it; its own sentence otherwise. */
function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.boost');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(BOOST_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
    >
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}

function ConfirmPayment({
  eventId,
  total,
}: {
  readonly eventId: string;
  readonly total: string;
}): React.JSX.Element {
  const t = useTranslations('events.boost');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();

  return (
    <div className="flex flex-col gap-3">
      <PaymentElement />
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button
        type="button"
        loading={confirming}
        disabled={stripe === null || elements === null}
        data-testid="boost-pay-now"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const result = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                // Used only when a bank's challenge must redirect; the page it
                // lands on reads nothing from the query but the flag.
                confirmParams: {
                  return_url: `${globalThis.location.origin}${boughtPath(eventId)}`,
                },
              });
              if (result.error !== undefined) {
                // Stripe's own message names the real reason (declined, expired…).
                setError(result.error.message ?? t('payFailed'));
                return;
              }
              router.push(boughtPath(eventId));
              router.refresh();
            } catch {
              setError(t('payFailed'));
            }
          });
        }}
      >
        {t('pay', { total })}
      </Button>
    </div>
  );
}
