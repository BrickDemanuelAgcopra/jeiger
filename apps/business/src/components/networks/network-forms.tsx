'use client';

/**
 * Founding a Pro Network, its profile, its logo and header, and closing it
 * (P100f · `NET-1`; feature map §27 row 2 "create, profile, logo, header,
 * description, links").
 *
 * ## The rules are the API's, and the form does not restate them
 *
 * A network's profile follows the group rules — `group.slug_rules`,
 * `group.name_max_length`, `group.max_social_links`, `group.allowed_domains` —
 * and its website `sponsor.url_policy`, all config rows the API resolves. The
 * form offers three link rows and lets the API's refusal say where the limit
 * is, the `group-forms.tsx` arrangement.
 *
 * ## The logo and header are the network's own photos
 *
 * `PATCH /networks/:id` refuses any other id (`media_not_owned`), so the
 * pickers offer the network's gallery, and the uploader above them is the only
 * way to put a photo in it — a network has no gallery screen of its own.
 */

import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Checkbox, Input } from '@jeiger/ui';
import type { Network } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  closeNetworkAction,
  createNetworkAction,
  setNetworkImagesAction,
  updateNetworkProfileAction,
} from '@/actions/network.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { PhotoPicker, type PhotoOption } from '@/components/page/page-fields';

const LINK_ROWS = [0, 1, 2] as const;

const TEXTAREA =
  'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

/** Name, URL, description, website and links — shared by founding and the profile. */
function ProfileFields({
  state,
  network,
}: {
  readonly state: ActionResult<unknown> | undefined;
  readonly network?: Network;
}): React.JSX.Element {
  const t = useTranslations('networks.fields');

  return (
    <>
      <Input
        name="name"
        label={t('name')}
        required
        maxLength={500}
        defaultValue={network?.name ?? ''}
        error={fieldError(state, 'name')}
      />
      <Input
        name="slug"
        label={t('slug')}
        mono
        maxLength={200}
        required={network !== undefined}
        defaultValue={network?.slug ?? ''}
        hint={t('slugHint')}
        error={fieldError(state, 'slug')}
      />
      <div className="space-y-1.5">
        <label htmlFor="network-description" className="type-label">
          {t('description')}
        </label>
        <textarea
          id="network-description"
          name="description"
          rows={5}
          maxLength={100_000}
          defaultValue={network?.description ?? ''}
          className={TEXTAREA}
        />
      </div>
      <Input
        name="websiteUrl"
        type="url"
        label={t('website')}
        maxLength={2_048}
        defaultValue={network?.websiteUrl ?? ''}
        error={fieldError(state, 'websiteUrl')}
      />
      <fieldset className="space-y-2">
        <legend className="type-label">{t('links')}</legend>
        <p className="text-sm text-foreground-muted">{t('linksHint')}</p>
        {LINK_ROWS.map((row) => (
          <div key={row} className="grid gap-2 sm:grid-cols-2">
            <Input
              name={`socialLabel${row}`}
              label={t('linkLabel', { number: row + 1 })}
              maxLength={60}
              defaultValue={network?.socialLinks[row]?.label ?? ''}
            />
            <Input
              name={`socialUrl${row}`}
              label={t('linkUrl', { number: row + 1 })}
              type="url"
              maxLength={2_000}
              defaultValue={network?.socialLinks[row]?.url ?? ''}
              error={fieldError(state, `socialLinks.${row}.url`)}
            />
          </div>
        ))}
      </fieldset>
    </>
  );
}

export function CreateNetworkForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks.create');
  const [state, action] = useActionState<ActionResult<never> | undefined, FormData>(
    createNetworkAction,
    IDLE,
  );

  return (
    <form action={action} className="max-w-2xl space-y-4" data-testid="network-create-form">
      {csrfField}
      <ProfileFields state={state} />
      <FormMessage state={state} />
      <Submit>{t('submit')}</Submit>
    </form>
  );
}

export function NetworkProfileForm({
  network,
  csrfField,
}: {
  readonly network: Network;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks');
  const [state, action] = useActionState<ActionResult<null> | undefined, FormData>(
    updateNetworkProfileAction,
    IDLE,
  );

  return (
    <form action={action} className="max-w-2xl space-y-4" data-testid="network-profile-form">
      {csrfField}
      <input type="hidden" name="networkId" value={network.id} />
      <ProfileFields state={state} network={network} />
      <FormMessage state={state} success={t('saved')} />
      <Submit>{t('save')}</Submit>
    </form>
  );
}

export function NetworkImagesForm({
  network,
  photos,
  csrfField,
}: {
  readonly network: Network;
  readonly photos: readonly PhotoOption[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks.images');
  const router = useRouter();
  const [state, action] = useActionState<ActionResult<null> | undefined, FormData>(
    setNetworkImagesAction,
    IDLE,
  );

  return (
    <div className="space-y-6">
      {/*
        `router.refresh()` rather than local state: the pickers are drawn from a
        server read of the gallery, and one round trip keeps them one answer.
      */}
      <MediaUploader
        ownerType="network"
        ownerId={network.id}
        label={t('upload')}
        onUploaded={() => {
          router.refresh();
        }}
      />

      <form action={action} className="max-w-2xl space-y-4" data-testid="network-images-form">
        {csrfField}
        <input type="hidden" name="networkId" value={network.id} />
        <PhotoPicker
          name="logoMediaId"
          label={t('logo')}
          noneLabel={t('none')}
          emptyMessage={t('photosEmpty')}
          photos={photos}
          selected={network.logoMediaId}
          {...errorProp(fieldError(state, 'logoMediaId'))}
        />
        <PhotoPicker
          name="headerMediaId"
          label={t('header')}
          noneLabel={t('none')}
          emptyMessage={t('photosEmpty')}
          photos={photos}
          selected={network.headerMediaId}
          {...errorProp(fieldError(state, 'headerMediaId'))}
        />
        {photos.length === 0 ? null : <Submit>{t('save')}</Submit>}
        <FormMessage state={state} success={t('saved')} />
      </form>
    </div>
  );
}

export function CloseNetworkForm({
  networkId,
  csrfField,
}: {
  readonly networkId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks.manage');

  return (
    <ActionForm
      action={closeNetworkAction}
      csrfField={csrfField}
      hidden={{ networkId }}
      label={t('closeTitle')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('closeHint')}</p>
      <Checkbox name="confirm" label={t('confirmClose')} />
      <Submit variant="danger">{t('close')}</Submit>
    </ActionForm>
  );
}

function errorProp(message: string | undefined): { readonly error?: string } {
  return message === undefined ? {} : { error: message };
}
