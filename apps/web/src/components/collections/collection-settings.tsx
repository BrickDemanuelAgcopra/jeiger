'use client';

/**
 * A collection's own controls — rename, describe, visibility, share,
 * collaborate, follow, report (`COL-1`, feature map §18).
 *
 * > "Create/rename/describe collections, notes, public/private, share, follow,
 * > collaborative (invite/remove), notifications, report"
 *
 * ## Visibility and sharing are two controls, and that is deliberate
 *
 * `SHAREABLE_VISIBILITIES` is `unlisted` and `public`; `private` is neither, and
 * `POST /collections/:id/share` refuses one. The alternative — a Share button
 * that quietly promotes a private collection to unlisted — would change
 * somebody's privacy setting as a side effect of asking for a link, which is
 * the one thing a share control must never do. So the visibility select is
 * beside the share button and the refusal says which to change.
 *
 * ## What renders comes from `relation`, not from a comparison of ids
 *
 * `CollectionResponse.relation` is `owner | collaborator | viewer` and its own
 * comment says "clients render affordances from this". A page that compared
 * `ownerId` to the viewer's id would be a second, weaker copy of a decision the
 * API already made — and would get collaborators wrong.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, Input, Select } from '@jeiger/ui';
import {
  COLLECTION_VISIBILITIES,
  isShareable,
  type Collection,
  type CollectionRelation,
} from '@jeiger/contracts';

import {
  inviteCollaborator,
  revokeCollectionShare,
  setCollectionFollow,
  shareCollection,
  updateCollection,
} from '@/actions/collection.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface CollectionSettingsProps {
  readonly csrf: string;
  readonly collection: Collection;
  /** The absolute share URL, built server-side from `NEXT_PUBLIC_SITE_URL`. */
  readonly shareUrl: string | null;
  readonly relation: CollectionRelation;
}

export function CollectionSettings({
  csrf,
  collection,
  shareUrl,
  relation,
}: CollectionSettingsProps): React.JSX.Element {
  const t = useTranslations('collections.settings');
  const [open, setOpen] = useState(false);

  const [saveResult, saveAction, saving] = useActionState(updateCollection, undefined);
  const [shareResult, shareAction, sharing] = useActionState(shareCollection, undefined);
  const [revokeResult, revokeAction, revoking] = useActionState(
    revokeCollectionShare,
    undefined,
  );
  const [inviteResult, inviteAction, inviting] = useActionState(inviteCollaborator, undefined);
  const [followResult, followAction, following] = useActionState(
    setCollectionFollow,
    undefined,
  );

  const isOwner = relation === 'owner';
  const isFollowing = followResult?.ok === true ? followResult.data.following : false;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {isOwner ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <Icon name="pencil" className="size-4" />
            {t('manage')}
          </Button>
        ) : (
          <form action={followAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="collectionId" value={collection.id} />
            <input type="hidden" name="following" value={isFollowing ? 'false' : 'true'} />
            <Button
              type="submit"
              size="sm"
              variant={isFollowing ? 'primary' : 'secondary'}
              aria-pressed={isFollowing}
              loading={following}
            >
              <Icon name="bookmark" className="size-4" />
              {isFollowing ? t('following') : t('follow')}
            </Button>
          </form>
        )}

        {shareUrl === null ? null : (
          <Input
            label={t('shareLink')}
            readOnly
            value={shareUrl}
            containerClassName="min-w-64 flex-1"
            onFocus={(event) => event.currentTarget.select()}
          />
        )}
      </div>

      <FormError result={followResult} />

      {isOwner && open ? (
        <div className="flex flex-col gap-4 rounded-lg border border-border p-4">
          <form action={saveAction} className="flex flex-col gap-3">
            <CsrfField token={csrf} />
            <input type="hidden" name="collectionId" value={collection.id} />

            <Input label={t('nameLabel')} name="name" defaultValue={collection.name} />
            <Input
              label={t('descriptionLabel')}
              name="description"
              defaultValue={collection.description ?? ''}
            />
            <Select
              label={t('visibilityLabel')}
              name="visibility"
              defaultValue={collection.visibility}
              hint={t('visibilityHint')}
              options={COLLECTION_VISIBILITIES.map((value) => ({
                value,
                label: t(`visibility.${value}`),
              }))}
            />

            <FormError result={saveResult} />

            <Button type="submit" size="sm" loading={saving} className="self-start">
              {t('save')}
            </Button>
          </form>

          <div className="flex flex-wrap items-end gap-2">
            <form action={shareAction}>
              <CsrfField token={csrf} />
              <input type="hidden" name="collectionId" value={collection.id} />
              <input type="hidden" name="visibility" value={collection.visibility} />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                loading={sharing}
                // Disabled with a reason attached, rather than hidden: "make it
                // unlisted first" is something the person can act on.
                disabled={!isShareable(collection.visibility)}
                title={isShareable(collection.visibility) ? undefined : t('shareNeedsVisibility')}
              >
                <Icon name="link" className="size-4" />
                {collection.shareSlug === null ? t('createLink') : t('replaceLink')}
              </Button>
            </form>

            {collection.shareSlug === null ? null : (
              <form action={revokeAction}>
                <CsrfField token={csrf} />
                <input type="hidden" name="collectionId" value={collection.id} />
                <Button type="submit" size="sm" variant="ghost" loading={revoking}>
                  {t('revokeLink')}
                </Button>
              </form>
            )}
          </div>

          <FormError result={shareResult} />
          <FormError result={revokeResult} />

          <form action={inviteAction} className="flex flex-wrap items-end gap-2">
            <CsrfField token={csrf} />
            <input type="hidden" name="collectionId" value={collection.id} />
            <Input
              label={t('inviteLabel')}
              name="userId"
              required
              hint={t('inviteHint')}
              containerClassName="min-w-64 flex-1"
            />
            <Button type="submit" size="sm" variant="secondary" loading={inviting}>
              <Icon name="user-plus" className="size-4" />
              {t('invite')}
            </Button>
          </form>

          <FormError result={inviteResult} />
        </div>
      ) : null}
    </section>
  );
}
