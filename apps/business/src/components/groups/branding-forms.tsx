'use client';

/**
 * A group's logo and website, and its sponsor strip — and a Pro Network's
 * sponsor strip, which is the same editor over a different owner
 * (P82b · `PAGE-1`; P100i · `NET-1`; feature map §25 rows 4 and 5, §27 row 2).
 *
 * ## Two of six fields, and the screen says where the other four are
 *
 * §25 row 4 reads "logo, header, name, description, website & social links".
 * P42 built four of them and they are not plan-gated — a group with no plan
 * still has a name — so this screen edits the two that `can('branding')` adds
 * and points at Settings for the rest. A screen that quietly held two of six
 * would have an organizer hunting for the cover image.
 *
 * ## An edit re-queues an approved sponsor, and that is said before it happens
 *
 * The API moves an approved sponsor back to `pending` when the name, the logo
 * or the link changes, because otherwise anybody running a group could swap an
 * approved logo for an unapproved one. The notice is above the form rather
 * than in the result, so the decision is informed rather than explained
 * afterwards.
 *
 * ## A rejection is shown to the organizer, and never to a visitor
 *
 * `decisionNote` is why a logo is not appearing, and an organizer who cannot
 * read it has no way to fix it. The group's public page carries neither the
 * status nor the note.
 */

import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { GroupBranding, Sponsor } from '@jeiger/contracts';
import { Badge, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  clearGroupBrandingAction,
  saveGroupBrandingAction,
} from '@/actions/group-branding.actions';
import {
  addSponsorAction,
  removeSponsorAction,
  reorderSponsorsAction,
  updateSponsorAction,
} from '@/actions/sponsor.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { PhotoPicker, fieldError, type PhotoOption } from '@/components/page/page-fields';
import {
  SPONSOR_OWNER_FIELD,
  sponsorMessages,
  type SponsorOwner,
  type SponsorOwnerType,
} from '@/lib/sponsor-owner';

export function GroupBrandingForm({
  groupId,
  csrfField,
  photos,
  branding,
  brandingLive,
}: {
  readonly groupId: string;
  readonly csrfField: React.ReactNode;
  readonly photos: readonly PhotoOption[];
  readonly branding: GroupBranding;
  /** Whether the group's page is showing them today. */
  readonly brandingLive: boolean;
}): React.JSX.Element {
  const t = useTranslations('groups.branding');
  const [state, formAction] = useActionState<ActionResult<GroupBranding> | undefined, FormData>(
    saveGroupBrandingAction,
    IDLE,
  );
  const errors = state === undefined || state.ok ? undefined : state.fieldErrors;

  return (
    <div className="space-y-6">
      {brandingLive ? null : (
        <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-foreground-muted">
          {t('notIncluded')}
        </p>
      )}

      {/*
        A group has no photo gallery screen of its own — the placeholder this
        page replaces said so in as many words — so the upload lives here, on
        the one screen that needs a photo to point at. The API's
        `GroupMediaOwnerContributor` asks `permission.group.edit` at this
        group's scope, the same key the page is drawn on.
      */}
      <OwnerPhotoUploader owner={{ type: 'group', id: groupId }} label={t('upload')} />

      <form action={formAction} className="space-y-4">
        {csrfField}
        <input type="hidden" name="groupId" value={groupId} />

        <PhotoPicker
          name="logoMediaId"
          label={t('logo')}
          hint={t('logoHint')}
          noneLabel={t('logoNone')}
          emptyMessage={t('photosEmpty')}
          photos={photos}
          selected={branding.logoMediaId}
          {...errorProp(fieldError(errors, 'logoMediaId'))}
        />

        <Input
          type="url"
          name="websiteUrl"
          label={t('website')}
          hint={t('websiteHint')}
          maxLength={2_048}
          defaultValue={branding.websiteUrl ?? ''}
          {...errorProp(fieldError(errors, 'websiteUrl'))}
        />

        <Submit>{t('save')}</Submit>
        <FormMessage state={state} success={t('saved')} />
      </form>

      <div className="border-t border-border pt-4">
        <p className="mb-2 text-sm text-foreground-muted">{t('clearHint')}</p>
        <ActionForm
          action={clearGroupBrandingAction}
          csrfField={csrfField}
          hidden={{ groupId }}
          success={t('cleared')}
          label={t('clear')}
        >
          <Submit variant="secondary">{t('clear')}</Submit>
        </ActionForm>
      </div>
    </div>
  );
}

export function SponsorEditor({
  owner,
  csrfField,
  photos,
  sponsor,
}: {
  /** A group's sponsors (P82b) or a Pro Network's (P100i); the logo is one of the owner's own photos. */
  readonly owner: SponsorOwner;
  readonly csrfField: React.ReactNode;
  readonly photos: readonly PhotoOption[];
  /** The sponsor being edited, or `undefined` for a new one. */
  readonly sponsor?: Sponsor;
}): React.JSX.Element {
  const t = useTranslations(sponsorMessages(owner.type));
  const action = sponsor === undefined ? addSponsorAction : updateSponsorAction;
  const [state, formAction] = useActionState<ActionResult<Sponsor> | undefined, FormData>(
    action,
    IDLE,
  );
  const errors = state === undefined || state.ok ? undefined : state.fieldErrors;

  /*
   * The uploader is drawn even with no photos yet — it is the only way to get
   * one, and a screen that said "no photos" and offered no way to add one
   * would be the placeholder this page replaced.
   */
  if (photos.length === 0) {
    return (
      <div className="space-y-4">
        <OwnerPhotoUploader owner={owner} label={t('upload')} />
        <p className="text-sm text-foreground-muted">{t('photosEmpty')}</p>
      </div>
    );
  }

  return (
    <form key={sponsor?.id ?? 'new'} action={formAction} className="space-y-4">
      {csrfField}
      <input type="hidden" name={SPONSOR_OWNER_FIELD[owner.type]} value={owner.id} />
      {sponsor === undefined ? null : <input type="hidden" name="sponsorId" value={sponsor.id} />}

      <p className="text-sm text-foreground-muted">{t('editRequeues')}</p>

      <Input
        name="name"
        label={t('name')}
        required
        maxLength={120}
        defaultValue={sponsor?.name ?? ''}
        {...errorProp(fieldError(errors, 'name'))}
      />

      <PhotoPicker
        name="logoMediaId"
        label={t('logo')}
        hint={t('logoHint')}
        noneLabel={t('logoNone')}
        emptyMessage={t('photosEmpty')}
        photos={photos}
        selected={sponsor?.logoMediaId ?? null}
        {...errorProp(fieldError(errors, 'logoMediaId'))}
      />

      <Input
        type="url"
        name="url"
        label={t('url')}
        hint={t('urlHint')}
        maxLength={2_048}
        defaultValue={sponsor?.url ?? ''}
        {...errorProp(fieldError(errors, 'url'))}
      />

      <Input
        name="description"
        label={t('description')}
        maxLength={1_000}
        defaultValue={sponsor?.description ?? ''}
        {...errorProp(fieldError(errors, 'description'))}
      />

      <Submit>{sponsor === undefined ? t('add') : t('save')}</Submit>
      <FormMessage state={state} success={sponsor === undefined ? t('added') : t('saved')} />
    </form>
  );
}

export function SponsorStatusBadge({
  ownerType,
  status,
}: {
  readonly ownerType: SponsorOwnerType;
  readonly status: Sponsor['status'];
}): React.JSX.Element {
  const t = useTranslations(sponsorMessages(ownerType));
  const tone = status === 'approved' ? 'success' : status === 'rejected' ? 'danger' : 'neutral';
  return <Badge tone={tone}>{t(`statuses.${status}`)}</Badge>;
}

export function SponsorRowActions({
  owner,
  csrfField,
  sponsorId,
  sponsorIds,
}: {
  readonly owner: SponsorOwner;
  readonly csrfField: React.ReactNode;
  readonly sponsorId: string;
  readonly sponsorIds: readonly string[];
}): React.JSX.Element {
  const t = useTranslations(sponsorMessages(owner.type));
  const ownerField = { [SPONSOR_OWNER_FIELD[owner.type]]: owner.id };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {(['up', 'down'] as const).map((direction) => (
        <ActionForm
          key={direction}
          action={reorderSponsorsAction}
          csrfField={csrfField}
          hidden={{ ...ownerField, sponsorId, direction }}
          success={t('reordered')}
          label={direction === 'up' ? t('moveUp') : t('moveDown')}
          className="contents"
        >
          {sponsorIds.map((id) => (
            <input key={id} type="hidden" name="sponsorIds" value={id} />
          ))}
          <Submit size="sm" variant="secondary">
            {direction === 'up' ? t('moveUp') : t('moveDown')}
          </Submit>
        </ActionForm>
      ))}

      <ActionForm
        action={removeSponsorAction}
        csrfField={csrfField}
        hidden={{ ...ownerField, sponsorId }}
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

/**
 * Add a photo this group or network can then use as its logo or its sponsors'.
 *
 * `router.refresh()` rather than local state: the picker below it is drawn
 * from a **server** read of the gallery, and appending an id here would give
 * the two a chance to disagree about what exists. One round trip, one answer.
 */
function OwnerPhotoUploader({
  owner,
  label,
}: {
  readonly owner: SponsorOwner;
  readonly label: string;
}): React.JSX.Element {
  const router = useRouter();
  return (
    <MediaUploader
      ownerType={owner.type}
      ownerId={owner.id}
      label={label}
      onUploaded={() => {
        router.refresh();
      }}
    />
  );
}

function errorProp(message: string | undefined): { readonly error?: string } {
  return message === undefined ? {} : { error: message };
}
