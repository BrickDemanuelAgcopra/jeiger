'use client';

/**
 * Buy an Event Boost or a Featured masonry placement (P93a · `ADS-2`; feature
 * map §26 "Buy").
 *
 * Two steps, because the second needs the first's answer — the web Boost
 * panel's arrangement (P87e):
 *
 * 1. **What to buy** — a package, what it promotes, the ad, optionally a
 *    narrower audience. `buyPromotion` records the campaign and its charge and
 *    answers a Stripe client secret. The `Idempotency-Key` is minted **when the
 *    person commits** and reused on a retry of the same package (P56).
 * 2. **Pay** — Stripe Elements, showing the amount the API actually charged,
 *    which is priced for the listing's country rather than for wherever this
 *    browser is (PRD §12 q833).
 *
 * The subject list is filtered by `PROMOTION_RULES[kind].subject`: a Featured
 * placement promotes a product, an Event Boost an event. Nothing here prices
 * anything or decides who may buy; `PromotionService` does.
 */

import { useActionState, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select, formatMoney } from '@jeiger/ui';
import {
  AD_CTA_KEYS,
  FLAG_PLATFORMS,
  PROMOTION_RULES,
  type AdPackage,
  type AdPromotionPurchaseResult,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { buyPromotion } from '@/actions/ads.actions';
import { AdsRefusal, FieldAlert, errorAt } from '@/components/ads/ads-parts';
import type { SubjectOption } from '@/components/ads/campaign-form';
import { StripeConfirm } from '@/components/ads/stripe-confirm';
import type { PhotoOption } from '@/components/page/page-fields';
import { CAMPAIGN_FIELDS as F } from '@/lib/ads-form';

export function PromotionCheckout({
  businessId,
  csrfField,
  packages,
  subjects,
  photos,
  listingLocationId,
  publishableKey,
  donePath,
  locale,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly packages: readonly AdPackage[];
  readonly subjects: readonly SubjectOption[];
  readonly photos: readonly PhotoOption[];
  readonly listingLocationId: string | null;
  /** `undefined` on a deployment with no Stripe key: the price list stays, the button does not. */
  readonly publishableKey: string | undefined;
  readonly donePath: string;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('ads');
  const [chosen, setChosen] = useState<string>(packages[0]?.id ?? '');
  const key = useRef<{ packageId: string; value: string } | null>(null);
  const [state, dispatch] = useActionState<
    ActionResult<AdPromotionPurchaseResult> | undefined,
    FormData
  >(buyPromotion, IDLE);
  const [pending, startBuying] = useTransition();

  const selected = packages.find((item) => item.id === chosen) ?? packages[0];
  const eligible =
    selected === undefined
      ? []
      : subjects.filter((option) => option.type === PROMOTION_RULES[selected.kind].subject);

  if (state?.ok === true && state.data.clientSecret !== null && publishableKey !== undefined) {
    const total = formatMoney(state.data.amountMinor, state.data.currency, locale);
    return (
      <section className="flex flex-col gap-3" data-testid="promotion-pay">
        <h3 className="type-h3">{t('promotions.payHeading')}</h3>
        <p className="text-sm" data-testid="promotion-total">
          {t('promotions.payTotal', { total })}
        </p>
        <StripeConfirm
          publishableKey={publishableKey}
          clientSecret={state.data.clientSecret}
          label={t('promotions.pay')}
          donePath={donePath}
        />
      </section>
    );
  }

  if (state?.ok === true && state.data.clientSecret === null) {
    // Settled with nothing for the browser to confirm.
    return (
      <output className="block text-sm" data-testid="promotion-bought">
        {t('done.bought')}
      </output>
    );
  }

  if (packages.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="promotion-no-packages">
        {t('promotions.noPackages')}
      </p>
    );
  }

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        // One key per decision: kept across a retry of the same package, replaced when it changes.
        if (key.current?.packageId !== chosen) {
          key.current = { packageId: chosen, value: crypto.randomUUID() };
        }
        data.set('idempotencyKey', key.current.value);
        startBuying(() => dispatch(data));
      }}
      className="flex flex-col gap-6"
      data-testid="promotion-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />

      <fieldset className="flex flex-col gap-2">
        <legend className="type-h3 mb-2">{t('promotions.package')}</legend>
        {packages.map((item) => {
          const price = item.prices[0];
          return (
            <label
              key={item.id}
              className="flex items-start gap-3 rounded-md border border-border px-3 py-2"
            >
              <input
                type="radio"
                name={F.packageId}
                value={item.id}
                checked={item.id === chosen}
                onChange={() => setChosen(item.id)}
                className="mt-1"
                data-testid={`promotion-package-${item.code}`}
              />
              <span className="flex flex-col">
                <span className="font-medium">
                  {item.name} · {t(`kinds.${item.kind}`)}
                </span>
                {item.description === null ? null : (
                  <span className="text-sm text-foreground-muted">{item.description}</span>
                )}
                {price === undefined ? null : (
                  <span className="text-sm">
                    {t('promotions.priceFor', {
                      price: formatMoney(price.amountMinor, price.currency, locale),
                      days: item.durationDays,
                    })}
                  </span>
                )}
              </span>
            </label>
          );
        })}
        <p className="text-xs text-foreground-muted">{t('promotions.priceNote')}</p>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="type-h3 mb-2">{t('promotions.subject')}</legend>
        {eligible.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="promotion-no-subjects">
            {t('promotions.noSubjects')}
          </p>
        ) : (
          <Select
            key={selected?.kind}
            name={F.subject}
            label={t('promotions.subject')}
            defaultValue={eligible[0]?.value}
            options={eligible.map((option) => ({ value: option.value, label: option.label }))}
            data-testid="promotion-subject"
          />
        )}
        <FieldAlert message={errorAt(state, F.subject)} />
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="type-h3 mb-2">{t('form.creative')}</legend>
        <Input
          name={F.headline}
          label={t('form.headline')}
          maxLength={60}
          required
          error={errorAt(state, F.headline)}
          data-testid="promotion-headline"
        />
        <Input
          name={F.body}
          label={t('form.body')}
          maxLength={140}
          error={errorAt(state, F.body)}
        />
        {photos.length === 0 ? null : (
          <Select
            name={F.imageMediaId}
            label={t('form.image')}
            hint={t('form.imageHint')}
            defaultValue=""
            options={[
              { value: '', label: t('form.noImage') },
              ...photos.map((photo) => ({ value: photo.id, label: photo.label })),
            ]}
          />
        )}
        <Select
          name={F.cta}
          label={t('form.cta')}
          defaultValue="view"
          options={AD_CTA_KEYS.map((value) => ({ value, label: t(`ctas.${value}`) }))}
        />
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="type-h3 mb-2">{t('form.audience')}</legend>
        <p className="text-sm text-foreground-muted">{t('form.audienceHint')}</p>
        <Input
          name={F.countries}
          label={t('form.countries')}
          hint={t('form.countriesHint')}
          error={errorAt(state, F.countries)}
        />
        {listingLocationId === null ? null : (
          <Checkbox
            name={F.locationIds}
            value={listingLocationId}
            label={t('form.near')}
            description={t('form.nearHint')}
          />
        )}
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t('form.platforms')}</span>
          {FLAG_PLATFORMS.map((platform) => (
            <Checkbox
              key={platform}
              name={F.platforms}
              value={platform}
              label={t(`platforms.${platform}`)}
            />
          ))}
        </div>
      </fieldset>

      {publishableKey === undefined ? (
        <output className="block text-sm text-foreground-muted" data-testid="promotion-no-stripe">
          {t('promotions.noStripe')}
        </output>
      ) : null}
      <AdsRefusal state={state} testId="promotion-refusal" />
      <div className="flex flex-col gap-2">
        <div>
          <Button
            type="submit"
            loading={pending}
            disabled={publishableKey === undefined || eligible.length === 0}
            data-testid="promotion-buy"
          >
            {t('promotions.buy')}
          </Button>
        </div>
        <p className="text-xs text-foreground-muted">{t('promotions.reviewNote')}</p>
      </div>
    </form>
  );
}
