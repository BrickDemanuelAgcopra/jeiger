'use client';

/**
 * Adding a business and claiming one (`BIZ-2`, feature map §8).
 *
 * ## The pin is required, and there are three ways to give it
 *
 * `AddBusinessPayloadSchema` requires coordinates, and
 * `validateBusinessCoordinates` refuses `(0, 0)` at the API — because that is
 * exactly what a form submits when the map never loaded. Nobody knows their
 * shop's latitude, so (TASK-195b) the one Map location field takes `lat, lng`
 * or a maps link pasted from the address bar, "Use my current location" fills
 * it from the browser, and an empty one is geocoded from the address when the
 * deployment has a provider. Only when all three come up empty does the form
 * ask — on the field, in words.
 *
 * ## A refusal keeps everything typed, and says which field
 *
 * The owner's first attempt on prod (2026-10-26) ended at one sentence: the
 * errors were never bound to the controls, and a React 19 `<form action>`
 * resets its fields after every submission, the failed ones included. So the
 * form submits from `onSubmit` (no reset), and each control shows its own
 * message.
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

import { useActionState, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import type { BusinessSubmission, Category } from '@jeiger/contracts';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { addBusinessAction, claimBusinessAction } from '@/actions/submission.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { controlFor } from '@/lib/add-business-form';
import { useCappedSelection } from '@/lib/capped-selection';

export function AddBusinessForm({
  categories,
  countries,
  csrfField,
  maxCategories,
}: {
  readonly categories: readonly Category[];
  /** `catalog.max_categories_per_business`, read from the API (TASK-271). */
  readonly maxCategories: number;
  /** ISO 3166-1 alpha-2 codes with their names in the viewer's language, sorted. */
  readonly countries: readonly { readonly code: string; readonly name: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const tAdd = useTranslations('addBusiness');
  const tPicker = useTranslations('picker');
  const [state, action, pending] = useActionState<
    ActionResult<BusinessSubmission> | undefined,
    FormData
  >(addBusinessAction, IDLE);
  const [, startTransition] = useTransition();
  const [pin, setPin] = useState('');
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);

  /** The control's message in words, or `undefined` while it is fine. */
  const errorFor = (control: AddBusinessControl): string | undefined => {
    if (state === undefined || state.ok) return undefined;
    const hit = state.fieldErrors.some((error) => controlFor(error.path) === control);
    return hit ? tAdd(`errors.${control}`, { max: maxCategories }) : undefined;
  };

  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };

  const locate = (): void => {
    setLocateError(null);
    const geolocation = globalThis.navigator?.geolocation;
    if (geolocation === undefined) {
      setLocateError(tAdd('locate.unsupported'));
      return;
    }
    setLocating(true);
    geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        setPin(`${position.coords.latitude.toFixed(6)}, ${position.coords.longitude.toFixed(6)}`);
      },
      (failure) => {
        setLocating(false);
        setLocateError(
          tAdd(failure.code === failure.PERMISSION_DENIED ? 'locate.denied' : 'locate.failed'),
        );
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  };

  const picked = useCappedSelection(maxCategories);
  const nameOf = (id: string): string =>
    categories.find((category) => category.id === id)?.name ?? id;
  const roots = categories.filter((category) => category.parentId === null);
  const childrenOf = (id: string): Category[] =>
    categories.filter((category) => category.parentId === id);
  const categoriesError = errorFor('categoryIds');
  const countryError = errorFor('country');

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="add-business-form" noValidate>
      {csrfField}

      {/*
       * `autoComplete="off"`, and every other field names its token: Chrome
       * read a bare `name` beside an address as the company line of a saved
       * profile, and picking a saved address overwrote "Captain's Bar" with
       * the profile's "Web Development" (prod, 2026-12-06).
       */}
      <Input
        name="name"
        label={t('name')}
        required
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        error={errorFor('name')}
      />
      <Input
        name="contactEmail"
        autoComplete="email"
        type="email"
        label={t('email')}
        required
        hint={tAdd('hints.email')}
        error={errorFor('contactEmail')}
      />
      <Input
        name="phone"
        autoComplete="tel"
        type="tel"
        label={t('phone')}
        hint={tAdd('hints.phone')}
        error={errorFor('phone')}
      />
      <Input
        name="website"
        autoComplete="url"
        label={t('website')}
        hint={tAdd('hints.website')}
        error={errorFor('website')}
      />

      <fieldset className="space-y-3" aria-describedby="add-business-categories-hint">
        <legend className="type-label">{t('categories')}</legend>
        <p id="add-business-categories-hint" className="type-caption text-foreground-muted">
          {tAdd('hints.categories', { max: maxCategories })}
        </p>
        <output
          aria-live="polite"
          data-testid="category-count"
          className={`block text-sm ${picked.atCap ? 'text-foreground' : 'text-foreground-muted'}`}
        >
          {picked.atCap
            ? tAdd('categoryCount.full', { max: maxCategories })
            : tAdd('categoryCount.some', { count: picked.selected.length, max: maxCategories })}
        </output>
        {roots.map((root) => {
          const children = childrenOf(root.id);
          return (
            <div key={root.id} className="space-y-2" data-slot="category-group">
              <Checkbox
                name="categoryIds"
                value={root.id}
                checked={picked.isChecked(root.id)}
                disabled={picked.isDisabled(root.id)}
                onCheckedChange={(ticked) => picked.toggle(root.id, ticked === true)}
                label={<span className="font-medium">{root.name}</span>}
              />
              {children.length === 0 ? null : (
                <div className="grid gap-2 ps-6 sm:grid-cols-2">
                  {children.map((child) => (
                    <Checkbox
                      key={child.id}
                      name="categoryIds"
                      value={child.id}
                      checked={picked.isChecked(child.id)}
                      disabled={picked.isDisabled(child.id)}
                      onCheckedChange={(ticked) => picked.toggle(child.id, ticked === true)}
                      label={child.name}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {categoriesError === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {categoriesError}
          </p>
        )}
        {picked.selected.length < 2 ? null : (
          <Select
            name="primaryCategoryId"
            label={tAdd('primaryCategory')}
            hint={tAdd('hints.primaryCategory')}
            value={picked.primary ?? ''}
            onChange={(value) => picked.choosePrimary(value)}
            options={picked.selected.map((id) => ({ value: id, label: nameOf(id) }))}
          />
        )}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name="line1"
          autoComplete="address-line1"
          label={t('line1')}
          required
          error={errorFor('line1')}
        />
        <Input
          name="line2"
          autoComplete="address-line2"
          label={t('line2')}
          error={errorFor('line2')}
        />
        <Input
          name="locality"
          autoComplete="address-level2"
          label={t('locality')}
          error={errorFor('locality')}
        />
        <Input
          name="region"
          autoComplete="address-level1"
          label={t('region')}
          error={errorFor('region')}
        />
        <Input
          name="postalCode"
          autoComplete="postal-code"
          label={t('postalCode')}
          error={errorFor('postalCode')}
        />
        <div className="space-y-1.5">
          <Select
            name="country"
            autoComplete="country"
            label={t('country')}
            required
            defaultValue=""
            aria-invalid={countryError === undefined ? undefined : true}
            options={[
              { value: '', label: tAdd('chooseCountry') },
              ...countries.map((country) => ({ value: country.code, label: country.name })),
            ]}
          />
          {countryError === undefined ? null : (
            <p role="alert" className="text-sm text-danger">
              {countryError}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Input
          name="pin"
          label={tAdd('pin')}
          mono
          value={pin}
          onChange={(event) => setPin(event.target.value)}
          hint={tAdd('hints.pin')}
          error={errorFor('pin')}
        />
        <Button type="button" variant="secondary" loading={locating} onClick={locate}>
          {tAdd('locate.button')}
        </Button>
        {locateError === null ? null : (
          <p role="alert" className="text-sm text-danger">
            {locateError}
          </p>
        )}
      </div>

      <FormMessage
        state={state}
        success={
          // TASK-254: no link is sent when the address is the account's own verified one.
          state?.ok === true && (state.data.emailVerifiedAt ?? null) !== null
            ? tAdd('sentProven')
            : tAdd('sent')
        }
      />
      {/* Sent is final: a second press would file the same listing twice
          (prod walk, 2026-11-22). "My submissions" is where it goes next. */}
      <Button type="submit" loading={pending} disabled={state?.ok === true}>
        {tPicker('add')}
      </Button>
    </form>
  );
}

/** The controls `errorFor` names; each has an `addBusiness.errors.*` sentence. */
type AddBusinessControl =
  | 'name'
  | 'contactEmail'
  | 'phone'
  | 'website'
  | 'categoryIds'
  | 'line1'
  | 'line2'
  | 'locality'
  | 'region'
  | 'postalCode'
  | 'country'
  | 'pin';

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
      {/* Sent is final: a second press would file the same listing twice
          (prod walk, 2026-11-22). "My submissions" is where it goes next. */}
      <Button type="submit" loading={pending} disabled={state?.ok === true}>
        {tPicker('claim')}
      </Button>
    </form>
  );
}
