'use client';

/**
 * `BIZ-2` — "Add-a-business with duplicate detection" (feature map §8: "Add new
 * business, detect existing, map pin, category, email verify").
 *
 * ## The pin is required, and it is placed on the tile-less map
 *
 * `AddBusinessPayloadSchema` requires `coordinates`, and the API validates them
 * again — `validateBusinessCoordinates` rejects a point out of range, Null
 * Island, and a pin outside the location the submission names. So the form
 * cannot submit without one, and the control is the same `SearchMap` the search
 * page uses: clicking places the pin, and the two numbers are shown so somebody
 * with a known latitude and longitude can type them instead.
 *
 * A map with no imagery is a poor way to find a street corner, and that is
 * stated on the page rather than hidden. When a tile provider is catalogued the
 * imagery appears behind this control with no change here. PRD §12.
 *
 * ## Duplicate detection refuses; it does not warn
 *
 * An `add` that scores as a duplicate is **rejected** by the API rather than
 * queued, and the refusal names the listing it matched. That message is shown
 * unchanged, because the one thing the submitter needs is *which* listing to
 * claim instead — and rewording it would lose exactly that.
 *
 * ## The address is proved out of band
 *
 * `add` is in `EMAIL_VERIFIED_SUBMISSION_KINDS`: the API emails a link and
 * drops the plaintext token, "which is what makes proving control of the
 * address mean something". So the success state says to check the inbox. There
 * is nothing else it could honestly say.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { Category } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { addBusiness } from '@/actions/business.actions';
import { CsrfField, errorFor, FormError, FormSuccess } from '@/components/forms/form-parts';
import { PinPicker } from '@/components/forms/pin-picker';

export interface AddBusinessFormProps {
  readonly csrf: string;
  readonly categories: readonly Category[];
}

export function AddBusinessForm({ csrf, categories }: AddBusinessFormProps): React.JSX.Element {
  const t = useTranslations('business.add');
  const [result, formAction, pending] = useActionState(addBusiness, undefined);
  const [pin, setPin] = useState<{ latitude: number; longitude: number } | null>(null);

  if (result?.ok === true) {
    // TASK-254: no link is sent when the address is the account's own verified one.
    return (
      <FormSuccess>
        {t(result.data.emailVerifiedAt === null ? 'submitted' : 'submittedProven')}
      </FormSuccess>
    );
  }

  return (
    <form action={formAction} className={glassPanel('flex max-w-xl flex-col gap-5 p-5 sm:p-6')}>
      <CsrfField token={csrf} />

      <FormError result={result} />

      <Input
        label={t('nameLabel')}
        name="name"
        required
        maxLength={200}
        error={errorFor(result, 'name')}
      />

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t('categoriesLegend')}</legend>
        {categories.length === 0 ? (
          // `TAX-1` seeds no categories, so a fresh installation has none to
          // offer. Saying so beats an empty box that looks broken.
          <p className="text-sm text-foreground-muted">{t('noCategories')}</p>
        ) : (
          <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border border-border p-2">
            {categories.map((category) => (
              <label key={category.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="categoryIds" value={category.id} />
                {category.name}
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('addressLegend')}</h3>
        <Input label={t('line1Label')} name="line1" required />
        <Input label={t('line2Label')} name="line2" />
        <Input label={t('cityLabel')} name="city" required />
        <Input label={t('regionLabel')} name="region" />
        <Input label={t('postalCodeLabel')} name="postalCode" />
        <Input
          label={t('countryLabel')}
          name="country"
          required
          maxLength={2}
          hint={t('countryHint')}
        />
      </div>

      <PinPicker
        value={pin}
        onChange={setPin}
        label={t('pinLabel')}
        hint={t('pinHint')}
        latitudeLabel={t('latitudeLabel')}
        longitudeLabel={t('longitudeLabel')}
        error={errorFor(result, 'coordinates')}
      />

      <Input label={t('phoneLabel')} name="phone" type="tel" />
      <Input label={t('websiteLabel')} name="website" type="url" />
      <Input
        label={t('contactEmailLabel')}
        name="contactEmail"
        type="email"
        required
        hint={t('contactEmailHint')}
        error={errorFor(result, 'contactEmail')}
      />

      <Button type="submit" loading={pending} className="self-start">
        {pending ? t('submitting') : t('submit')}
      </Button>
    </form>
  );
}
