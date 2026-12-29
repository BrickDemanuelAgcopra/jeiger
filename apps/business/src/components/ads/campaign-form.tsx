'use client';

/**
 * The campaign wizard (P93a · `ADS-1`; feature map §26 "Campaign wizard").
 *
 * One form in five sections — the campaign, where it appears, the audience,
 * bid and budget, the ad — because the API takes one body and the service
 * checks it whole (a placement against the subject, a monthly cap against the
 * daily budget). A multi-step form whose steps were saved one by one would be
 * five drafts that each fail a rule another step owns.
 *
 * ## A refusal keeps what was typed
 *
 * React 19 resets a `<form action>` once its action settles, a refusal
 * included (P88e). So the form dispatches from `onSubmit` inside a transition
 * and keeps `action` only for a browser with no JavaScript; its inputs are
 * uncontrolled with `defaultValue`s, which nothing then resets.
 *
 * ## `settings` mode draws the reviewed half read-only
 *
 * A submitted campaign keeps the subject and creative its reviewer saw
 * (`creative_locked`). Those controls are drawn read-only and **still posted**,
 * because the write body is the whole campaign and a missing subject would be
 * a 400 rather than "unchanged". The start is read-only for the same reason:
 * the service keeps a live campaign's start.
 */

import { useActionState, useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  AD_BID_MODELS,
  AD_CTA_KEYS,
  AD_OBJECTIVES,
  AD_PACING_MODES,
  FLAG_PLATFORMS,
  type AdCampaign,
  type AdSubjectType,
  type AdTargetingOptions,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveCampaign } from '@/actions/ads.actions';
import { AdsRefusal, FieldAlert, errorAt } from '@/components/ads/ads-parts';
import type { PhotoOption } from '@/components/page/page-fields';
import { CAMPAIGN_FIELDS as F, subjectOf, subjectValue } from '@/lib/ads-form';
import { placementsFor } from '@/lib/ads-view';
import { localFromInstant } from '@/lib/business-page-form';
import { fromMinorUnits } from '@/lib/product-form';

export interface SubjectOption {
  readonly value: string;
  readonly label: string;
  readonly type: AdSubjectType;
}

/** A stored amount back into its box; a new campaign's boxes start empty. */
function money(value: number | null | undefined): string {
  return value === undefined ? '' : fromMinorUnits(value);
}

const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const NO_TARGETS: AdTargetingOptions = { categories: [], locations: [], interests: [] };

export function CampaignForm({
  businessId,
  csrfField,
  campaign,
  mode,
  subjects,
  photos,
  listingLocationId,
  timezone,
  targets = NO_TARGETS,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  /** Absent for a new draft. */
  readonly campaign?: AdCampaign;
  readonly mode: 'full' | 'settings';
  readonly subjects: readonly SubjectOption[];
  readonly photos: readonly PhotoOption[];
  /** The listing's own place, for the "near this listing" choice. */
  readonly listingLocationId: string | null;
  /** The listing's IANA zone — what the schedule's wall clock is read in. */
  readonly timezone: string | null;
  /**
   * TASK-316 · what this business may aim at: its categories and their
   * parents, the areas above its place, and the interest catalogue. Absent or
   * empty, the form draws no picker and carries a campaign's choices unchanged.
   */
  readonly targets?: AdTargetingOptions;
}): React.JSX.Element {
  const t = useTranslations('ads');
  const ids = useId();
  const locked = mode === 'settings';
  const [state, dispatch] = useActionState<ActionResult<AdCampaign> | undefined, FormData>(
    saveCampaign,
    IDLE,
  );
  const [pending, startSaving] = useTransition();

  const initialSubject =
    campaign === undefined ? (subjects[0]?.value ?? '') : subjectValue(campaign.subject);
  const [subject, setSubject] = useState(initialSubject);
  const subjectType = (subjectOf(subject)?.type ?? 'business') as AdSubjectType;
  const placements = placementsFor(subjectType);
  const chosen = new Set(campaign?.placements ?? placements);

  const targeting = campaign?.targeting;
  const nearChosen =
    listingLocationId !== null && (targeting?.locationIds ?? []).includes(listingLocationId);
  // TASK-316 · what is offered is drawn as a box; what a campaign carries that
  // is no longer offered is sent back unchanged, so a save never drops it.
  const widerPlaces = targets.locations.filter((place) => place.id !== listingLocationId);
  const offeredPlaces = new Set(widerPlaces.map((place) => place.id));
  const offeredCategories = new Set(targets.categories.map((category) => category.id));
  const offeredInterests = new Set(targets.interests.map((interest) => interest.key));
  const otherLocations = (targeting?.locationIds ?? []).filter(
    (id) => id !== listingLocationId && !offeredPlaces.has(id),
  );
  const otherCategories = (targeting?.categoryIds ?? []).filter((id) => !offeredCategories.has(id));
  const otherInterests = (targeting?.interests ?? []).filter((key) => !offeredInterests.has(key));
  const kept = otherLocations.length + otherCategories.length + otherInterests.length;

  const moneyHint =
    campaign === undefined
      ? t('form.moneyHintNew')
      : t('form.moneyHint', { currency: campaign.currency });
  const zone = timezone ?? 'UTC';

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startSaving(() => dispatch(data));
      }}
      className="flex flex-col gap-8"
      data-testid="campaign-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      {campaign === undefined ? null : (
        <input type="hidden" name="campaignId" value={campaign.id} />
      )}

      <fieldset className="flex flex-col gap-4">
        <legend className="type-h3 mb-2">{t('form.basics')}</legend>
        <Input
          name={F.name}
          label={t('form.name')}
          hint={t('form.nameHint')}
          defaultValue={campaign?.name ?? ''}
          maxLength={120}
          required
          error={errorAt(state, F.name)}
          data-testid="campaign-name"
        />
        <Select
          name={F.objective}
          label={t('form.objective')}
          defaultValue={campaign?.objective ?? 'traffic'}
          options={AD_OBJECTIVES.map((value) => ({ value, label: t(`objectives.${value}`) }))}
          data-testid="campaign-objective"
        />
        <div className="flex flex-col gap-1.5">
          <Select
            name={locked ? undefined : F.subject}
            label={t('form.subject')}
            hint={t('form.subjectHint')}
            value={subject}
            onChange={setSubject}
            disabled={locked}
            options={subjects.map((option) => ({ value: option.value, label: option.label }))}
            data-testid="campaign-subject"
          />
          {locked ? <input type="hidden" name={F.subject} value={subject} /> : null}
          <FieldAlert message={errorAt(state, F.subject)} />
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2" key={subjectType}>
        <legend className="type-h3 mb-2">{t('form.placements')}</legend>
        <p className="text-sm text-foreground-muted">{t('form.placementsHint')}</p>
        {placements.map((placement) => (
          <Checkbox
            key={placement}
            name={F.placements}
            value={placement}
            defaultChecked={chosen.has(placement)}
            label={t(`placements.${placement}`)}
            data-testid={`campaign-placement-${placement}`}
          />
        ))}
        <FieldAlert message={errorAt(state, F.placements)} />
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="type-h3 mb-2">{t('form.audience')}</legend>
        <p className="text-sm text-foreground-muted">{t('form.audienceHint')}</p>
        <Input
          name={F.countries}
          label={t('form.countries')}
          hint={t('form.countriesHint')}
          defaultValue={(targeting?.countries ?? []).join(', ')}
          error={errorAt(state, F.countries)}
          data-testid="campaign-countries"
        />
        {listingLocationId === null ? (
          <p className="text-sm text-foreground-muted">{t('form.noPlace')}</p>
        ) : (
          <Checkbox
            name={F.locationIds}
            value={listingLocationId}
            defaultChecked={nearChosen}
            label={t('form.near')}
            description={t('form.nearHint')}
            data-testid="campaign-near"
          />
        )}
        {widerPlaces.length === 0 ? null : (
          <div className="flex flex-col gap-1" data-testid="campaign-places">
            <span className="text-sm font-medium">{t('form.widerPlaces')}</span>
            <p className="text-xs text-foreground-muted">{t('form.widerPlacesHint')}</p>
            {widerPlaces.map((place) => (
              <Checkbox
                key={place.id}
                name={F.locationIds}
                value={place.id}
                defaultChecked={(targeting?.locationIds ?? []).includes(place.id)}
                label={place.name}
              />
            ))}
          </div>
        )}
        {targets.categories.length === 0 ? null : (
          <div className="flex flex-col gap-1" data-testid="campaign-categories">
            <span className="text-sm font-medium">{t('form.categories')}</span>
            <p className="text-xs text-foreground-muted">{t('form.categoriesHint')}</p>
            {targets.categories.map((category) => (
              <Checkbox
                key={category.id}
                name={F.categoryIds}
                value={category.id}
                defaultChecked={(targeting?.categoryIds ?? []).includes(category.id)}
                label={category.name}
              />
            ))}
          </div>
        )}
        {targets.interests.length === 0 ? null : (
          <div className="flex flex-col gap-1" data-testid="campaign-interests">
            <span className="text-sm font-medium">{t('form.interests')}</span>
            <p className="text-xs text-foreground-muted">{t('form.interestsHint')}</p>
            <div className="grid max-h-56 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
              {targets.interests.map((interest) => (
                <Checkbox
                  key={interest.key}
                  name={F.interests}
                  value={interest.key}
                  defaultChecked={(targeting?.interests ?? []).includes(interest.key)}
                  label={interest.label}
                />
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-keywords`} className="text-sm font-medium">
            {t('form.keywords')}
          </label>
          <textarea
            id={`${ids}-keywords`}
            name={F.keywords}
            rows={3}
            defaultValue={(targeting?.keywords ?? []).join('\n')}
            aria-describedby={`${ids}-keywords-hint`}
            className={TEXTAREA}
            data-testid="campaign-keywords"
          />
          <p id={`${ids}-keywords-hint`} className="text-xs text-foreground-muted">
            {errorAt(state, F.keywords) ?? t('form.keywordsHint')}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t('form.platforms')}</span>
          {FLAG_PLATFORMS.map((platform) => (
            <Checkbox
              key={platform}
              name={F.platforms}
              value={platform}
              defaultChecked={(targeting?.platforms ?? []).includes(platform)}
              label={t(`platforms.${platform}`)}
            />
          ))}
        </div>
        {/* Choices a campaign carries that are not offered here, carried so a save never drops them. */}
        {otherLocations.map((id) => (
          <input key={`l-${id}`} type="hidden" name={F.locationIds} value={id} />
        ))}
        {otherCategories.map((id) => (
          <input key={`c-${id}`} type="hidden" name={F.categoryIds} value={id} />
        ))}
        {otherInterests.map((key) => (
          <input key={`i-${key}`} type="hidden" name={F.interests} value={key} />
        ))}
        {kept === 0 ? null : (
          <p className="text-xs text-foreground-muted">{t('form.kept', { count: kept })}</p>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="type-h3 mb-2">{t('form.bidding')}</legend>
        <Select
          name={F.bidModel}
          label={t('form.bidModel')}
          defaultValue={campaign?.bidModel ?? 'cpc'}
          options={AD_BID_MODELS.map((value) => ({ value, label: t(`bidModels.${value}`) }))}
          data-testid="campaign-bid-model"
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <Input
            name={F.bid}
            label={t('form.bid')}
            hint={`${t('form.bidHint')} ${moneyHint}`}
            inputMode="decimal"
            mono
            required
            defaultValue={money(campaign?.bidMinor)}
            error={errorAt(state, F.bid)}
            data-testid="campaign-bid"
          />
          <Input
            name={F.dailyBudget}
            label={t('form.dailyBudget')}
            hint={moneyHint}
            inputMode="decimal"
            mono
            required
            defaultValue={money(campaign?.dailyBudgetMinor)}
            error={errorAt(state, F.dailyBudget)}
            data-testid="campaign-daily"
          />
          <Input
            name={F.monthlyBudget}
            label={t('form.monthlyBudget')}
            hint={t('form.monthlyBudgetHint')}
            inputMode="decimal"
            mono
            defaultValue={money(campaign?.monthlyBudgetMinor)}
            error={errorAt(state, F.monthlyBudget)}
            data-testid="campaign-monthly"
          />
        </div>
        <Select
          name={F.pacing}
          label={t('form.pacing')}
          defaultValue={campaign?.pacing ?? 'asap'}
          options={AD_PACING_MODES.map((value) => ({ value, label: t(`pacing.${value}`) }))}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            name={F.impressionsPerDay}
            label={t('form.impressionsPerDay')}
            hint={t('form.limitHint')}
            inputMode="numeric"
            defaultValue={campaign?.limits.impressionsPerDay?.toString() ?? ''}
            error={errorAt(state, F.impressionsPerDay)}
          />
          <Input
            name={F.clicksPerDay}
            label={t('form.clicksPerDay')}
            hint={t('form.limitHint')}
            inputMode="numeric"
            defaultValue={campaign?.limits.clicksPerDay?.toString() ?? ''}
            error={errorAt(state, F.clicksPerDay)}
          />
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="type-h3 mb-2">{t('form.schedule')}</legend>
        <p className="text-sm text-foreground-muted">
          {t('form.scheduleHint', { timezone: zone })}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            type="datetime-local"
            name={F.startsAt}
            label={t('form.startsAt')}
            readOnly={locked}
            defaultValue={localFromInstant(campaign?.startsAt ?? null, timezone)}
            error={errorAt(state, F.startsAt)}
          />
          <Input
            type="datetime-local"
            name={F.endsAt}
            label={t('form.endsAt')}
            defaultValue={localFromInstant(campaign?.endsAt ?? null, timezone)}
            error={errorAt(state, F.endsAt)}
          />
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="type-h3 mb-2">{t('form.creative')}</legend>
        <Input
          name={F.headline}
          label={t('form.headline')}
          defaultValue={campaign?.creative.headline ?? ''}
          maxLength={60}
          required
          readOnly={locked}
          error={errorAt(state, F.headline)}
          data-testid="campaign-headline"
        />
        <Input
          name={F.body}
          label={t('form.body')}
          defaultValue={campaign?.creative.body ?? ''}
          maxLength={140}
          readOnly={locked}
          error={errorAt(state, F.body)}
          data-testid="campaign-body"
        />
        {photos.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('form.noPhotos')}</p>
        ) : (
          <Select
            name={locked ? undefined : F.imageMediaId}
            label={t('form.image')}
            hint={t('form.imageHint')}
            disabled={locked}
            defaultValue={campaign?.creative.imageMediaId ?? ''}
            options={[
              { value: '', label: t('form.noImage') },
              ...photos.map((photo) => ({ value: photo.id, label: photo.label })),
            ]}
          />
        )}
        {locked && campaign?.creative.imageMediaId != null ? (
          <input type="hidden" name={F.imageMediaId} value={campaign.creative.imageMediaId} />
        ) : null}
        <FieldAlert message={errorAt(state, F.imageMediaId)} />
        <Select
          name={locked ? undefined : F.cta}
          label={t('form.cta')}
          disabled={locked}
          defaultValue={campaign?.creative.cta ?? 'view'}
          options={AD_CTA_KEYS.map((value) => ({ value, label: t(`ctas.${value}`) }))}
        />
        {locked && campaign !== undefined ? (
          <input type="hidden" name={F.cta} value={campaign.creative.cta} />
        ) : null}
      </fieldset>

      <div className="flex flex-col gap-2">
        <AdsRefusal state={state} testId="campaign-form-refusal" />
        <div>
          <Button type="submit" loading={pending} data-testid="campaign-save">
            {campaign === undefined ? t('form.save') : t('form.saveChanges')}
          </Button>
        </div>
      </div>
    </form>
  );
}
