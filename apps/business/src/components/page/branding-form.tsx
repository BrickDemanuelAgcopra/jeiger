'use client';

/**
 * The listing's page upgrades: the logo, the custom button and the photo
 * slideshow (P82b · `PAGE-1`; feature map §25 row 1).
 *
 * ## Drawn whether or not the plan includes branding
 *
 * `@Requires('branding')` is on the API's write, and `can()`'s category step
 * takes the listing's categories off the *write* request — so this app cannot
 * know in advance whether a save will be refused, and a form hidden on a guess
 * would hide it from businesses that do hold the key. The panel therefore
 * renders, says plainly when the upgrade is not live, and lets the write answer
 * with the API's own `reason: 'plan'`.
 *
 * Saying so matters more here than on most screens, because **an upgrade is a
 * rendering decision**: a plan that lapses hides the logo and keeps the column,
 * so a business whose logo has stopped appearing has not lost it. The notice
 * says that in as many words, which is the difference between "your plan
 * changed" and "our software deleted your logo".
 *
 * ## Removing is its own form, and its own decision
 *
 * `DELETE /businesses/:id/page` is never plan-gated, because a business whose
 * plan lapsed must still be able to take its own branding down. It is a second
 * `<form>` rather than a checkbox on this one, so no submit can be re-pointed
 * at it — and the hint says what it does *not* touch: the photos stay in the
 * gallery.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import type { BusinessAction, CustomCta } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { clearBrandingAction, saveBrandingAction } from '@/actions/business-page.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import {
  CtaFields,
  PhotoChecklist,
  PhotoPicker,
  fieldError,
  type PhotoOption,
} from '@/components/page/page-fields';

export function BrandingForm({
  businessId,
  csrfField,
  photos,
  videos,
  logoMediaId,
  cta,
  slideshowMediaIds,
  slideshowVideoId,
  brandingLive,
  ctaOptions,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly photos: readonly PhotoOption[];
  /** TASK-325 · the listing's own videos; the slideshow may carry one. */
  readonly videos: readonly PhotoOption[];
  readonly logoMediaId: string | null;
  readonly cta: CustomCta | null;
  readonly slideshowMediaIds: readonly string[];
  /** The video the slideshow carries now (`slideshowVideoOf`), or none. */
  readonly slideshowVideoId: string | null;
  /** `upgrades.branding` from the listing read — what the page is showing today. */
  readonly brandingLive: boolean;
  readonly ctaOptions: Readonly<Record<string, string>>;
}): React.JSX.Element {
  const t = useTranslations('pageUpgrades');
  const [state, formAction] = useActionState<
    ActionResult<{ readonly saved: true }> | undefined,
    FormData
  >(saveBrandingAction, IDLE);

  const errors = state === undefined || state.ok ? undefined : state.fieldErrors;

  return (
    <div className="space-y-6">
      {brandingLive ? null : (
        <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-foreground-muted">
          {t('notIncluded')}
        </p>
      )}

      <form action={formAction} className="space-y-4">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />

        <PhotoPicker
          name="logoMediaId"
          label={t('logo')}
          hint={t('logoHint')}
          noneLabel={t('logoNone')}
          emptyMessage={t('photosEmpty')}
          photos={photos}
          selected={logoMediaId}
          {...(fieldError(errors, 'logoMediaId') === undefined
            ? {}
            : { error: fieldError(errors, 'logoMediaId') as string })}
        />

        <CtaFields
          action={(cta?.action ?? null) as BusinessAction | null}
          label={cta?.label ?? null}
          copy={{
            action: t('ctaAction'),
            none: t('ctaNone'),
            label: t('ctaLabel'),
            hint: t('ctaHint'),
            options: ctaOptions,
          }}
          {...(errors === undefined ? {} : { errors })}
        />

        <PhotoChecklist
          name="slideshowMediaIds"
          legend={t('slideshow')}
          hint={t('slideshowHint')}
          emptyMessage={t('photosEmpty')}
          photos={photos}
          selected={slideshowMediaIds}
        />

        {/*
         * TASK-325 · one video among the photographs. Chosen here and sent in
         * the same list; a video still being prepared or checked may be chosen
         * and shows once it has been approved.
         */}
        <PhotoPicker
          name="slideshowVideoId"
          label={t('video')}
          hint={t('videoHint')}
          noneLabel={t('videoNone')}
          emptyMessage={t('videosEmpty')}
          photos={videos}
          selected={slideshowVideoId}
        />

        {/* The API attaches a photo-ownership refusal to `mediaIds`, which is
            neither of this form's two photo controls — so it is rendered here
            rather than silently dropped on a path nothing binds. */}
        {fieldError(errors, 'mediaIds') === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {fieldError(errors, 'mediaIds')}
          </p>
        )}

        <Submit>{t('save')}</Submit>
        <FormMessage state={state} success={t('saved')} />
      </form>

      <div className="border-t border-border pt-4">
        <p className="mb-2 text-sm text-foreground-muted">{t('clearHint')}</p>
        <ActionForm
          action={clearBrandingAction}
          csrfField={csrfField}
          hidden={{ businessId }}
          success={t('cleared')}
          label={t('clear')}
        >
          <Submit variant="secondary">{t('clear')}</Submit>
        </ActionForm>
      </div>
    </div>
  );
}
