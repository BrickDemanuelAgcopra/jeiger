'use client';

/**
 * Dating filters (P72 · `DATE-2`; feature map §15 "Filters").
 *
 * Two forms because they are two routes with two gates: the basic filters are
 * self-service (`PUT /me/dating/filters`, no `@Requires`), the advanced and the
 * regional ethnicity tier are `filters.advanced` / `filters.ethnicity`. A tier
 * whose `access` answer is a refusal renders the upgrade notice **instead of**
 * its controls — a control that 403s on save is a worse prompt than a sentence.
 *
 * The fields are the server's (`fields`, from the profile-field catalogue with
 * its `premium` flag), so a field an administrator moves between tiers moves
 * here with no release.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import type { DatingFilterField, DatingFiltersView } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { saveAdvancedFilters, saveBasicFilters } from '@/actions/dating.actions';
import { CsrfField, FormError, FormSuccess, SubmitButton } from '@/components/forms/form-parts';
import { UpgradeNotice } from '@/components/dating/upgrade-notice';

const INPUT = 'rounded-input border border-border bg-surface-sunken px-2 py-1 text-sm';

export function FiltersForm({
  view,
  csrf,
}: {
  readonly view: DatingFiltersView;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('dating.filters');
  const [basicResult, basicAction] = useActionState(saveBasicFilters, undefined);
  const [advancedResult, advancedAction] = useActionState(saveAdvancedFilters, undefined);

  const basic = view.basic;
  const languages = view.fields.find((field) => field.key === 'languages');
  const tiers = [
    { tier: 'advanced', access: view.access.advanced },
    { tier: 'ethnicity', access: view.access.ethnicity },
  ] as const;

  return (
    <div className="flex flex-col gap-8">
      <form
        action={basicAction}
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
        aria-labelledby="basic-heading"
      >
        <h2 id="basic-heading" className="type-h3">
          {t('basic')}
        </h2>
        <CsrfField token={csrf} />
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t('ageMin')}
            <input
              name="ageMin"
              type="number"
              min={18}
              max={120}
              defaultValue={basic.ageMin ?? ''}
              className={INPUT}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t('ageMax')}
            <input
              name="ageMax"
              type="number"
              min={18}
              max={120}
              defaultValue={basic.ageMax ?? ''}
              className={INPUT}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t('distance')}
            <input
              name="distanceKm"
              type="number"
              min={1}
              max={20000}
              defaultValue={basic.distanceKm ?? ''}
              placeholder={t('distanceDefault')}
              className={INPUT}
            />
          </label>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input name="verifiedOnly" type="checkbox" defaultChecked={basic.verifiedOnly} />
          {t('verifiedOnly')}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input name="similarInterests" type="checkbox" defaultChecked={basic.similarInterests} />
          {t('similarInterests')}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            name="showOthersWhenExhausted"
            type="checkbox"
            defaultChecked={basic.showOthersWhenExhausted}
          />
          {t('showOthers')}
        </label>
        {languages?.options == null || languages.options.length === 0 ? null : (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-semibold">{languages.label}</legend>
            <div className="flex flex-wrap gap-3">
              {languages.options.map((option) => (
                <label key={option.key} className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    name="languages"
                    value={option.key}
                    defaultChecked={basic.languages.includes(option.key)}
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <p className="type-caption text-foreground-subtle">{t('seekingNote')}</p>
        <FormError result={basicResult} />
        {basicResult?.ok === true ? <FormSuccess>{t('saved')}</FormSuccess> : null}
        <SubmitButton pendingLabel={t('saving')} className="self-start">
          {t('save')}
        </SubmitButton>
      </form>

      <form
        action={advancedAction}
        className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
        aria-labelledby="advanced-heading"
      >
        <h2 id="advanced-heading" className="type-h3">
          {t('advanced')}
        </h2>
        <CsrfField token={csrf} />
        {tiers.map(({ tier, access }) => {
          const fields = view.fields.filter((field) => field.tier === tier);
          if (fields.length === 0) return null;
          if (!access.allowed) {
            return <UpgradeNotice key={tier} feature={t(`tier.${tier}`)} reason={access.reason} />;
          }
          return fields.map((field) => (
            <AdvancedField key={field.key} field={field} value={view.advanced[field.key]} />
          ));
        })}
        <FormError result={advancedResult} />
        {advancedResult?.ok === true ? <FormSuccess>{t('saved')}</FormSuccess> : null}
        {view.access.advanced.allowed || view.access.ethnicity.allowed ? (
          <SubmitButton pendingLabel={t('saving')} className="self-start">
            {t('save')}
          </SubmitButton>
        ) : null}
      </form>
    </div>
  );
}

function AdvancedField({
  field,
  value,
}: {
  readonly field: DatingFilterField;
  readonly value: DatingFiltersView['advanced'][string] | undefined;
}): React.JSX.Element {
  const t = useTranslations('dating.filters');

  if (field.type === 'number') {
    const range = value !== undefined && !Array.isArray(value) ? value : undefined;
    return (
      <fieldset className="flex flex-wrap items-end gap-3">
        <legend className="text-sm font-semibold">
          {field.label}
          {field.unit === null ? '' : ` (${field.unit})`}
        </legend>
        <label className="flex flex-col gap-1 text-sm">
          {t('min')}
          <input
            name={`adv.${field.key}.min`}
            type="number"
            defaultValue={range?.min ?? ''}
            className={INPUT}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('max')}
          <input
            name={`adv.${field.key}.max`}
            type="number"
            defaultValue={range?.max ?? ''}
            className={INPUT}
          />
        </label>
      </fieldset>
    );
  }

  const chosen = Array.isArray(value) ? value : [];
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-semibold">{field.label}</legend>
      {field.options === null ? (
        <p className="type-caption text-foreground-subtle">{t('noOptions')}</p>
      ) : (
        <div className="flex flex-wrap gap-3">
          {field.options.map((option) => (
            <label key={option.key} className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                name={`adv.${field.key}`}
                value={option.key}
                defaultChecked={chosen.includes(option.key)}
              />
              {option.label}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
