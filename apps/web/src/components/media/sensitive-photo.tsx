'use client';

/**
 * A photograph the Private Detector covered, and what a viewer may do about it
 * (`MED-1`; feature map §17 row 4: "nudity blur w/ view-anyway/delete/block/
 * report").
 *
 * ## Four affordances, each drawn only where it is true
 *
 * | | who it is for | what it calls |
 * |---|---|---|
 * | **View anyway** | anybody | nothing — React state on this component |
 * | **Report** | anybody signed in | `POST /media/:id/report` |
 * | **Block** | a viewer looking at a **person's** photograph | `POST /blocks` |
 * | **Delete** | a viewer who may manage the item | `DELETE /media/:id` |
 *
 * The last two are the interesting ones, and they are the reason `safety` is a
 * bag of optional facts rather than four booleans this component works out.
 *
 * **Block needs an account to block.** A media item hangs off an *entity* —
 * `ownerType` is `business`, `product`, `review`, `conversation`, `profile`…
 * — and only some of those are a person. Offering "block" under a
 * restaurant's dining-room photograph would be a control with nobody on the
 * other end of it, so the surface passes `ownerUserId` only where it knows the
 * owner is an account, and only where it is not the viewer's own.
 *
 * **Delete needs a permission the wire does not carry.** The API accepts a
 * delete from the uploader or from anyone who may manage the owning entity,
 * and `MediaView` says which of those the viewer is nowhere. So the *surface*
 * decides — a library of your own photographs draws it; a stranger's gallery
 * does not — and drawing it anywhere else would be a button that 403s, which
 * P54 settled is worse than not drawing it.
 *
 * ## An uncovered picture stays uncovered only for this page view
 *
 * `revealed` is state here and nothing writes it down. A reveal that survived
 * a reload would be a durable record, on the viewer's own device, of which
 * photographs they chose to uncover; nobody asked for that record and there is
 * no route that would keep it server-side either.
 *
 * ## A photograph that is not sensitive renders exactly as it did before
 *
 * No wrapper, no extra element, no controls. The safety actions belong to the
 * cover: putting a report button under every photograph on the site is a
 * different feature, and §17 row 3 already has a home for it.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, SensitiveCover } from '@jeiger/ui';

import { blockUser } from '@/actions/social.actions';
import { deleteMedia, reportMedia } from '@/actions/media.actions';
import type { ActionResult } from '@/actions/action-result';
import type { ApiReportReason } from '@/lib/server/content';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface PhotoSafety {
  readonly csrf: string;
  readonly mediaId: string;
  /** The reasons an administrator catalogued. Empty ships a free-text note. */
  readonly reportReasons: readonly ApiReportReason[];
  /**
   * The account this photograph belongs to, when the surface knows it is one
   * and it is not the viewer's own. Absent draws no block control.
   */
  readonly ownerUserId?: string | undefined;
  /** The viewer may delete this item. The surface knows; the wire does not. */
  readonly canDelete?: boolean;
  /** The path to re-render after a delete. */
  readonly returnTo?: string;
}

export function SensitivePhoto({
  sensitive,
  previewUrl,
  safety,
  className,
  children,
}: {
  readonly sensitive: boolean;
  readonly previewUrl?: string | undefined;
  /** Absent for a signed-out viewer: every control here needs an account. */
  readonly safety?: PhotoSafety | undefined;
  readonly className?: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('media.sensitive');
  const [revealed, setRevealed] = useState(false);

  if (!sensitive) return <>{children}</>;

  return (
    <SensitiveCover
      revealed={revealed}
      onReveal={() => setRevealed(true)}
      previewUrl={previewUrl}
      className={className}
      labels={{ notice: t('notice'), reveal: t('reveal'), hidden: t('hidden') }}
      actions={safety === undefined ? null : <PhotoSafetyRow safety={safety} />}
    >
      {children}
    </SensitiveCover>
  );
}

/**
 * Report, block and delete, in that order: the mildest first.
 *
 * Exported because a surface with its own cover — the gallery, whose grid tile
 * cannot nest a button inside a button — still wants these controls where it
 * has room for them.
 */
export function PhotoSafetyRow({ safety }: { readonly safety: PhotoSafety }): React.JSX.Element {
  const t = useTranslations('media.sensitive');
  const [reporting, setReporting] = useState(false);

  const [blockResult, blockAction, blocking] = useWriteState(blockUser);
  const [deleteResult, deleteAction, deleting] = useWriteState(deleteMedia);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setReporting((on) => !on)}
          aria-expanded={reporting}
        >
          {t('report')}
        </Button>

        {safety.ownerUserId === undefined ? null : (
          <form action={blockAction}>
            <CsrfField token={safety.csrf} />
            <input type="hidden" name="userId" value={safety.ownerUserId} />
            <Button type="submit" size="sm" variant="ghost" loading={blocking}>
              {t('block')}
            </Button>
          </form>
        )}

        {safety.canDelete === true ? (
          <form action={deleteAction}>
            <CsrfField token={safety.csrf} />
            <input type="hidden" name="mediaId" value={safety.mediaId} />
            {safety.returnTo === undefined ? null : (
              <input type="hidden" name="returnTo" value={safety.returnTo} />
            )}
            <Button type="submit" size="sm" variant="danger" loading={deleting}>
              {t('delete')}
            </Button>
          </form>
        ) : null}
      </div>

      {blockResult?.ok === true ? (
        <output className="type-caption text-foreground-muted">{t('blocked')}</output>
      ) : (
        <FormError result={blockResult} />
      )}
      <FormError result={deleteResult} />

      {reporting ? <ReportPhotoForm safety={safety} onDone={() => setReporting(false)} /> : null}
    </div>
  );
}

/**
 * The report form — `report_reasons` if an administrator wrote any, a free-text
 * note if not.
 *
 * The catalogue ships empty (no design document names a single reason), so an
 * empty `<select>` here would be a form nobody could submit. Same fallback as
 * every other report form in this app.
 */
function ReportPhotoForm({
  safety,
  onDone,
}: {
  readonly safety: PhotoSafety;
  readonly onDone: () => void;
}): React.JSX.Element {
  const t = useTranslations('media.sensitive');
  const [result, formAction, pending] = useWriteState(reportMedia);

  if (result?.ok === true) {
    return <output className="type-caption text-foreground-muted">{t('reported')}</output>;
  }

  return (
    <form action={formAction} className="flex flex-col gap-2 rounded-md bg-surface-muted p-3">
      <CsrfField token={safety.csrf} />
      <input type="hidden" name="mediaId" value={safety.mediaId} />

      <label className="flex flex-col gap-1 type-caption">
        {t('reportReason')}
        {safety.reportReasons.length === 0 ? (
          <input
            name="reason"
            required
            maxLength={60}
            pattern="[a-z0-9][a-z0-9_]*"
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
          />
        ) : (
          <select
            name="reason"
            required
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
          >
            {safety.reportReasons.map((reason) => (
              <option key={reason.key} value={reason.key}>
                {reason.label}
              </option>
            ))}
          </select>
        )}
      </label>

      <label className="flex flex-col gap-1 type-caption">
        {t('reportDetail')}
        <textarea
          name="detail"
          rows={2}
          maxLength={2_000}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      </label>

      <FormError result={result} />

      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="danger" loading={pending}>
          {t('sendReport')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

/**
 * `useActionState` over one of this module's actions.
 *
 * Only the generic is interesting: every action here returns
 * `ActionResult<T>`, so one helper types all three forms and a component does
 * not restate the `useActionState` generics beside each `<form>`.
 */
function useWriteState<T>(
  action: (previous: ActionResult<T> | undefined, form: FormData) => Promise<ActionResult<T>>,
): [ActionResult<T> | undefined, (form: FormData) => void, boolean] {
  return useActionState<ActionResult<T> | undefined, FormData>(action, undefined);
}
