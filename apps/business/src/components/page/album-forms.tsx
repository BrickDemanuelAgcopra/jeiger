'use client';

/**
 * Writing a portfolio album, and moving one in the order
 * (P82b · `PAGE-1`; feature map §25 row 3).
 *
 * ## The photo rows are three parallel fields, zipped by position
 *
 * `itemMediaId`, `itemRole` and `itemCaption` are repeated once per row, which
 * is what a list inside one `<form>` sends without JavaScript. The parser drops
 * a row with no photo chosen, so the editor can offer more rows than anybody
 * fills in — and a **`before` needs an `after`**, a rule the API applies and
 * this form deliberately does not restate: a comparison with one side reads as
 * a mistake rather than as a portfolio, and the message that says so is the
 * API's own, bound to the field it names.
 *
 * ## Cost is a range in minor units, and an empty box says nothing
 *
 * "From £200 to £400" is what a portfolio entry can honestly say; a single
 * number reads as a quote. Both boxes empty means the album says nothing about
 * cost, which is not the same as free — so neither becomes zero.
 *
 * ## Labels come from the platform, and there are none yet
 *
 * `business.portfolio_labels` ships empty, the `business.highlight_keys`
 * posture: the column, the control and the validation are real and nothing is
 * selectable until an administrator writes the vocabulary. The screen says
 * that rather than drawing an empty multi-select.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { PORTFOLIO_ITEM_ROLES, type BusinessAction, type PortfolioAlbum } from '@jeiger/contracts';
import { Checkbox, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  removeAlbumAction,
  reorderAlbumsAction,
  saveAlbumAction,
} from '@/actions/business-page.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import {
  CtaFields,
  fieldError,
  photoOptions,
  type PhotoOption,
} from '@/components/page/page-fields';

const TEXTAREA =
  'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** How many photo rows the editor offers. The API decides how many may be filled. */
export const ITEM_ROWS = 8;

export function AlbumEditor({
  businessId,
  csrfField,
  photos,
  album,
  labels,
  currency,
  ctaOptions,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly photos: readonly PhotoOption[];
  readonly album?: PortfolioAlbum;
  /** `business.portfolio_labels`, which ships empty. */
  readonly labels: readonly string[];
  /** The listing's currency, so the cost boxes are labelled in something. */
  readonly currency: string;
  readonly ctaOptions: Readonly<Record<string, string>>;
}): React.JSX.Element {
  const t = useTranslations('portfolio');
  const [state, formAction] = useActionState<ActionResult<PortfolioAlbum> | undefined, FormData>(
    saveAlbumAction,
    IDLE,
  );
  const errors = state === undefined || state.ok ? undefined : state.fieldErrors;

  // At least one empty row beyond what the album already holds, so adding a
  // photo never needs a second save.
  const rows = Math.max(ITEM_ROWS, (album?.items.length ?? 0) + 1);
  const options = photoOptions(photos, t('photosEmpty'));

  if (photos.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('photosEmpty')}</p>;
  }

  return (
    <form key={album?.id ?? 'new'} action={formAction} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      {album === undefined ? null : <input type="hidden" name="albumId" value={album.id} />}

      <Input
        name="title"
        label={t('albumTitle')}
        required
        maxLength={120}
        defaultValue={album?.title ?? ''}
        {...errorProp(fieldError(errors, 'title'))}
      />

      <div className="space-y-1.5">
        <label htmlFor="album-description" className="type-label">
          {t('description')}
        </label>
        <textarea
          id="album-description"
          name="description"
          rows={5}
          maxLength={5_000}
          defaultValue={album?.description ?? ''}
          className={TEXTAREA}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          name="costMin"
          label={t('costMin')}
          inputMode="decimal"
          mono
          hint={t('costHint')}
          defaultValue={majorOf(album?.costMinMinor ?? null)}
          {...errorProp(fieldError(errors, 'costMinMinor'))}
        />
        <Input
          name="costMax"
          label={t('costMax')}
          inputMode="decimal"
          mono
          defaultValue={majorOf(album?.costMaxMinor ?? null)}
          {...errorProp(fieldError(errors, 'costMaxMinor'))}
        />
        <Input
          name="costCurrency"
          label={t('costCurrency')}
          maxLength={3}
          mono
          defaultValue={album?.costCurrency ?? currency}
          {...errorProp(fieldError(errors, 'costCurrency'))}
        />
      </div>

      <Input
        type="number"
        name="timelineDays"
        label={t('timelineDays')}
        min={1}
        max={3_650}
        defaultValue={album?.timelineDays === undefined ? '' : (album.timelineDays ?? '')}
        {...errorProp(fieldError(errors, 'timelineDays'))}
      />

      <fieldset className="space-y-2">
        <legend className="type-label">{t('labels')}</legend>
        {labels.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('labelsEmpty')}</p>
        ) : (
          <ul className="flex flex-wrap gap-3">
            {labels.map((label) => (
              <li key={label} className="flex items-center gap-2 text-sm">
                <input
                  id={`label-${label}`}
                  type="checkbox"
                  name="labels"
                  value={label}
                  defaultChecked={album?.labels.includes(label) ?? false}
                  className="size-4"
                />
                <label htmlFor={`label-${label}`}>{label}</label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="type-label">{t('photos')}</legend>
        <p className="text-sm text-foreground-muted">{t('photosHint')}</p>
        {fieldError(errors, 'items') === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {fieldError(errors, 'items')}
          </p>
        )}
        {Array.from({ length: rows }, (_, index) => {
          const item = album?.items[index];
          return (
            <div key={index} className="grid gap-2 sm:grid-cols-3">
              <Select
                name="itemMediaId"
                label={`${t('photos')} ${String(index + 1)}`}
                defaultValue={item?.mediaId ?? ''}
                options={[...options]}
              />
              <Select
                name="itemRole"
                label={t('role')}
                defaultValue={item?.role ?? 'photo'}
                options={PORTFOLIO_ITEM_ROLES.map((role) => ({
                  value: role,
                  label: t(`roles.${role}`),
                }))}
              />
              <Input
                name="itemCaption"
                label={t('caption')}
                maxLength={280}
                defaultValue={item?.caption ?? ''}
              />
            </div>
          );
        })}
      </fieldset>

      <CtaFields
        action={(album?.cta?.action ?? null) as BusinessAction | null}
        label={album?.cta?.label ?? null}
        copy={{
          action: t('ctaAction'),
          none: t('ctaNone'),
          label: t('ctaLabel'),
          options: ctaOptions,
        }}
        {...(errors === undefined ? {} : { errors })}
      />

      <Checkbox
        name="publish"
        label={t('publish')}
        defaultChecked={album?.status === 'published'}
      />

      <Submit>{t('save')}</Submit>
      <FormMessage state={state} success={t('saved')} />
    </form>
  );
}

/**
 * Move an album up or down, and take one down.
 *
 * The whole order goes with the move, because the API refuses a partial list —
 * so two organizers reordering at once cannot interleave into an order neither
 * chose; the second write no longer matches and is refused.
 */
export function AlbumRowActions({
  businessId,
  csrfField,
  albumId,
  albumIds,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly albumId: string;
  readonly albumIds: readonly string[];
}): React.JSX.Element {
  const t = useTranslations('portfolio');

  return (
    <div className="flex flex-wrap items-center gap-2">
      {(['up', 'down'] as const).map((direction) => (
        <ActionForm
          key={direction}
          action={reorderAlbumsAction}
          csrfField={csrfField}
          hidden={{ businessId, albumId, direction }}
          success={t('reordered')}
          label={direction === 'up' ? t('moveUp') : t('moveDown')}
          className="contents"
        >
          {albumIds.map((id) => (
            <input key={id} type="hidden" name="albumIds" value={id} />
          ))}
          <Submit size="sm" variant="secondary">
            {direction === 'up' ? t('moveUp') : t('moveDown')}
          </Submit>
        </ActionForm>
      ))}

      <ActionForm
        action={removeAlbumAction}
        csrfField={csrfField}
        hidden={{ businessId, albumId }}
        success={t('removed')}
        label={t('remove')}
        className="contents"
      >
        <Submit size="sm" variant="danger">
          {t('remove')}
        </Submit>
      </ActionForm>
    </div>
  );
}

/** Minor units back into what somebody types. `null` is an empty box. */
function majorOf(minor: number | null): string {
  return minor === null ? '' : (minor / 100).toFixed(2);
}

function errorProp(message: string | undefined): { readonly error?: string } {
  return message === undefined ? {} : { error: message };
}
