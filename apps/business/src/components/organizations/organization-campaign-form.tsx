'use client';

/**
 * Draft or edit an organization's campaign (P101i · `ADS-3` over P101c's
 * `POST`/`PUT /organizations/:id/ads/campaigns`).
 *
 * No bid and no budget: the price and the daily cap are the active contract's
 * line, so the product radio offers only what that contract sells a campaign
 * of, and each product offers only the subjects it may promote — a Showcase
 * the brand or one location, a Spotlight a location's product. The audience is
 * one of the organization's own (P101g), or everybody. The form dispatches
 * without React's post-action reset (P100k), so a refusal keeps every box.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { AD_CTA_KEYS, AD_OBJECTIVES, type AdCampaign } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveEnterpriseCampaignAction } from '@/actions/organization-ads.actions';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import {
  CAMPAIGN_FORM_FIELDS as F,
  campaignControlOf,
  subjectTypesOf,
  type CampaignProduct,
  type SubjectType,
} from '@/lib/organization-ads';

export interface CampaignChoice {
  readonly id: string;
  readonly label: string;
}

const SELECT = 'rounded-md border border-border bg-surface px-3 py-2 text-sm';

export function OrganizationCampaignForm({
  organizationId,
  products,
  locations,
  locationProducts,
  audiences,
  campaign,
  csrfField,
}: {
  readonly organizationId: string;
  /** What the active contract sells a campaign of. */
  readonly products: readonly CampaignProduct[];
  readonly locations: readonly CampaignChoice[];
  /** Each active location's products, labelled "Location · Product". */
  readonly locationProducts: readonly CampaignChoice[];
  /** `null` when the audiences could not be read: the campaign is then for everybody. */
  readonly audiences: readonly CampaignChoice[] | null;
  /** The campaign being edited; absent to draft a new one. */
  readonly campaign?: AdCampaign;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.ads.form');
  const tAds = useTranslations('ads');
  const ids = useId();
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    saveEnterpriseCampaignAction,
    IDLE,
  );
  const startProduct =
    campaign?.enterpriseProduct !== null &&
    campaign?.enterpriseProduct !== undefined &&
    products.includes(campaign.enterpriseProduct)
      ? campaign.enterpriseProduct
      : products[0];
  const [product, setProduct] = useState<CampaignProduct | undefined>(startProduct);
  const types = product === undefined ? [] : subjectTypesOf(product);
  const savedType = campaign?.subject.type as SubjectType | undefined;
  const [subjectType, setSubjectType] = useState<SubjectType | undefined>(
    savedType !== undefined && types.includes(savedType) ? savedType : types[0],
  );
  const shownType =
    subjectType !== undefined && types.includes(subjectType) ? subjectType : types[0];
  const errorAt = (control: string): string | undefined =>
    state?.ok === false
      ? state.fieldErrors.find((error) => campaignControlOf(error.path) === control)?.message
      : undefined;

  const subjectError = errorAt(F.subjectType);
  const audienceError = errorAt(F.audienceId);

  return (
    <form
      onSubmit={submitWithoutReset(action)}
      className="flex flex-col gap-5"
      aria-label={campaign === undefined ? t('newLabel') : t('editLabel')}
      data-testid="organization-campaign-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="organizationId" value={organizationId} />
      {campaign === undefined ? null : (
        <input type="hidden" name={F.campaignId} value={campaign.id} />
      )}

      <Input
        name={F.name}
        label={t('name')}
        maxLength={120}
        required
        defaultValue={campaign?.name ?? ''}
        error={errorAt(F.name)}
        data-testid="campaign-name"
      />

      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">{t('product')}</legend>
        {products.map((choice) => (
          <label key={choice} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={F.product}
              value={choice}
              checked={product === choice}
              onChange={() => setProduct(choice)}
              data-testid={`campaign-product-${choice}`}
            />
            <span>{t(`products.${choice}`)}</span>
          </label>
        ))}
        <p className="text-xs text-foreground-muted">{t('productHint')}</p>
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-objective`} className="text-sm font-medium">
          {t('objective')}
        </label>
        <select
          id={`${ids}-objective`}
          name={F.objective}
          defaultValue={campaign?.objective ?? 'awareness'}
          className={SELECT}
        >
          {AD_OBJECTIVES.map((objective) => (
            <option key={objective} value={objective}>
              {tAds(`objectives.${objective}`)}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="flex flex-col gap-2" data-testid="campaign-subject">
        <legend className="mb-1 text-sm font-medium">{t('subject')}</legend>
        {types.length > 1 ? (
          <div className="flex flex-col gap-1" role="radiogroup" aria-label={t('subjectKind')}>
            {types.map((type) => (
              <label key={type} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={F.subjectType}
                  value={type}
                  checked={shownType === type}
                  onChange={() => setSubjectType(type)}
                  data-testid={`campaign-subject-${type}`}
                />
                <span>{t(`subjects.${type}`)}</span>
              </label>
            ))}
          </div>
        ) : shownType === undefined ? null : (
          <input type="hidden" name={F.subjectType} value={shownType} />
        )}
        {shownType === 'business' ? (
          <SubjectSelect
            id={`${ids}-location`}
            name={F.businessId}
            label={t('location')}
            choices={locations}
            defaultValue={campaign?.subject.type === 'business' ? campaign.subject.id : ''}
            empty={t('noLocations')}
          />
        ) : null}
        {shownType === 'product' ? (
          <SubjectSelect
            id={`${ids}-product`}
            name={F.productId}
            label={t('locationProduct')}
            choices={locationProducts}
            defaultValue={campaign?.subject.type === 'product' ? campaign.subject.id : ''}
            empty={t('noProducts')}
          />
        ) : null}
        {shownType === 'organization' ? (
          <p className="text-xs text-foreground-muted">{t('brandHint')}</p>
        ) : null}
        {subjectError === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {subjectError}
          </p>
        )}
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-audience`} className="text-sm font-medium">
          {t('audience')}
        </label>
        <select
          id={`${ids}-audience`}
          name={F.audienceId}
          defaultValue={campaign?.audienceId ?? ''}
          className={SELECT}
          data-testid="campaign-audience"
        >
          <option value="">{t('everybody')}</option>
          {(audiences ?? []).map((audience) => (
            <option key={audience.id} value={audience.id}>
              {audience.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-foreground-muted">
          {audiences === null ? t('audiencesUnread') : t('audienceHint')}
        </p>
        {audienceError === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {audienceError}
          </p>
        )}
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{t('creative')}</legend>
        <Input
          name={F.headline}
          label={t('headline')}
          maxLength={60}
          required
          defaultValue={campaign?.creative.headline ?? ''}
          error={errorAt(F.headline)}
          data-testid="campaign-headline"
        />
        <Input
          name={F.body}
          label={t('body')}
          maxLength={140}
          defaultValue={campaign?.creative.body ?? ''}
          error={errorAt(F.body)}
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-cta`} className="text-sm">
            {t('cta')}
          </label>
          <select
            id={`${ids}-cta`}
            name={F.cta}
            defaultValue={campaign?.creative.cta ?? 'learn_more'}
            className={SELECT}
          >
            {AD_CTA_KEYS.map((cta) => (
              <option key={cta} value={cta}>
                {tAds(`ctas.${cta}`)}
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      {state?.ok === false ? (
        <p
          role="alert"
          className="text-sm text-danger"
          data-testid="campaign-refusal"
          data-code={state.code}
        >
          {state.message}
        </p>
      ) : null}
      <div>
        <Button type="submit" loading={pending} data-testid="campaign-save">
          {campaign === undefined ? t('create') : t('save')}
        </Button>
      </div>
    </form>
  );
}

function SubjectSelect({
  id,
  name,
  label,
  choices,
  defaultValue,
  empty,
}: {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly choices: readonly CampaignChoice[];
  readonly defaultValue: string;
  readonly empty: string;
}): React.JSX.Element {
  const t = useTranslations('organizations.ads.form');
  if (choices.length === 0) return <p className="text-sm text-foreground-muted">{empty}</p>;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <select id={id} name={name} defaultValue={defaultValue} className={SELECT}>
        <option value="">{t('choose')}</option>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
    </div>
  );
}
