'use client';

/**
 * Adding a business and claiming one (`BIZ-2`, feature map §8).
 *
 * ## The pin is two numbers, and it is required
 *
 * `AddBusinessPayloadSchema` requires coordinates, and
 * `validateBusinessCoordinates` refuses `(0, 0)` at the API — because that is
 * exactly what a form submits when the map never loaded, and it would put a
 * shop in the Gulf of Guinea and into every "near me" search run from a browser
 * with no location. A map picker needs a tile provider and a key this
 * deployment may not have; PRD §12 carries it.
 *
 * ## The email is verified before anybody reviews the submission
 *
 * Feature map §8's "email verify". A link goes to the address given here and
 * the plaintext token exists only in that email — `SubmissionService` drops it
 * deliberately, which is what makes proving control of the address mean
 * something. So the success state says "check your email" rather than offering
 * a link.
 *
 * ## Claim evidence is optional, and a claim with none is simply weaker
 *
 * The schema allows an empty list. Whether that is enough is an administrator's
 * judgement, not this form's — so the form asks for documents and does not
 * insist.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { BusinessSubmission, Category } from '@jeiger/contracts';
import { Button, Checkbox, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { addBusinessAction, claimBusinessAction } from '@/actions/submission.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';

export function AddBusinessForm({
  categories,
  csrfField,
}: {
  readonly categories: readonly Category[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const tPicker = useTranslations('picker');
  const [state, action, pending] = useActionState<
    ActionResult<BusinessSubmission> | undefined,
    FormData
  >(addBusinessAction, IDLE);

  return (
    <form action={action} className="space-y-4">
      {csrfField}

      <Input name="name" label={t('name')} required />
      <Input name="contactEmail" type="email" label={t('email')} required />
      <Input name="phone" label={t('phone')} />
      <Input name="website" type="url" label={t('website')} />

      <fieldset className="space-y-2">
        <legend className="type-label">{t('categories')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {categories.map((category) => (
            <Checkbox
              key={category.id}
              name="categoryIds"
              value={category.id}
              label={category.name}
            />
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input name="line1" label={t('line1')} required />
        <Input name="line2" label={t('line2')} />
        <Input name="locality" label={t('locality')} />
        <Input name="region" label={t('region')} />
        <Input name="postalCode" label={t('postalCode')} />
        <Input name="country" label={t('country')} maxLength={2} mono required />
        <Input name="latitude" label={t('latitude')} mono inputMode="decimal" required />
        <Input name="longitude" label={t('longitude')} mono inputMode="decimal" required />
      </div>

      <FormMessage state={state} success={tPicker('submissions')} />
      <Button type="submit" loading={pending}>
        {tPicker('add')}
      </Button>
    </form>
  );
}

export function ClaimBusinessForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const tPicker = useTranslations('picker');
  const tVerification = useTranslations('verification');
  const [state, action, pending] = useActionState<
    ActionResult<BusinessSubmission> | undefined,
    FormData
  >(claimBusinessAction, IDLE);
  const [businessId, setBusinessId] = useState('');
  const [evidence, setEvidence] = useState<readonly string[]>([]);

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      {evidence.map((id) => (
        <input key={id} type="hidden" name="evidenceMediaIds" value={id} />
      ))}

      <Input
        name="businessId"
        label={tPicker('claim')}
        mono
        required
        value={businessId}
        onChange={(event) => setBusinessId(event.target.value)}
        /*
         * The listing's id, found on its public page. There is no search here:
         * `GET /businesses/:idOrSlug` is public and the consumer app already
         * has the search that finds one — duplicating it would be a second
         * search over the same index with its own idea of what matches.
         */
        hint="The listing's id, from its page on JEIGER."
      />
      <Input name="contactEmail" type="email" label={t('email')} required />

      <label className="block space-y-1.5">
        <span className="type-label block">{t('nameChangeReason')}</span>
        <textarea
          name="statement"
          rows={3}
          required
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      </label>

      {/*
       * Only once there is a listing to own the files: media is owned by
       * `(business, id)`, so the uploader has nothing to attach to until the id
       * is typed.
       */}
      {businessId.length === 0 ? null : (
        <MediaUploader
          ownerType="business"
          ownerId={businessId}
          label={tVerification('documents')}
          accept="image/*,application/pdf"
          onUploaded={(media) => setEvidence((current) => [...current, media.id])}
        />
      )}

      <FormMessage state={state} success={tPicker('submissions')} />
      <Button type="submit" loading={pending}>
        {tPicker('claim')}
      </Button>
    </form>
  );
}
