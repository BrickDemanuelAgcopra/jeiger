'use client';

/**
 * One item in the media moderation queue (`MED-1`, feature map §40).
 *
 * ## The image is shown, from a signed URL the API chose
 *
 * Moderation content lives in the private bucket, so a variant carries a
 * short-TTL `signedUrl` rather than a CDN path. This renders whichever of the
 * two the API set and never constructs either — `previewUrl` in
 * `lib/server/content.ts` picks the variant. `<img>` rather than `next/image`
 * deliberately: the optimiser would need `remotePatterns` for a bearer URL on
 * an origin that changes with the deployment, and proxying somebody's
 * un-moderated photograph through the console's own origin is worse than
 * loading it directly.
 *
 * ## An item with no variant is shown, not hidden
 *
 * A video in transcode has none yet, and an image with none is a pipeline
 * failure worth seeing. Both render as a placeholder saying which, rather than
 * as a blank card or as nothing at all.
 *
 * ## Reject and delete are different buttons and say so
 *
 * Rejecting keeps the row and its objects as private evidence, which is what an
 * appeal points at. Deleting removes them. The second is for content that must
 * not remain even as evidence, and it is irreversible.
 */

import { useActionState } from 'react';
import { Badge, Button, Input } from '@jeiger/ui';
import type { MediaView } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  decideMediaAction,
  deleteMediaAction,
  type MediaWriteResult,
} from '@/actions/content.actions';
import { FormMessage } from '@/components/form-message';

export function MediaCard({
  item,
  preview,
  canModerate,
  from,
  csrfField,
}: {
  readonly item: MediaView;
  /** The URL `previewUrl` chose, or `undefined` when nothing is rendered yet. */
  readonly preview: string | undefined;
  readonly canModerate: boolean;
  /** The path to refresh after a decision — the queue is reachable from two nodes. */
  readonly from: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [decisionState, decisionAction, decisionPending] = useActionState<
    ActionResult<MediaWriteResult> | undefined,
    FormData
  >(decideMediaAction, undefined);

  const [deleteState, deleteAction, deletePending] = useActionState<
    ActionResult<{ id: string }> | undefined,
    FormData
  >(deleteMediaAction, undefined);

  return (
    <article className="space-y-2 rounded-card border border-border p-3">
      <div className="flex aspect-video items-center justify-center overflow-hidden rounded-card bg-surface-muted">
        {preview === undefined ? (
          <p className="p-3 text-center text-xs text-foreground-muted">
            {item.kind === 'video'
              ? 'No poster yet — the transcode worker has not finished.'
              : 'No variant was rendered. That is a pipeline failure rather than a slow one.'}
          </p>
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element -- see the header:
             a bearer URL on a per-deployment origin cannot be an optimiser
             remotePattern, and proxying un-moderated content through this
             app's own origin is the worse of the two options. */
          <img
            src={preview}
            alt={item.caption ?? `Awaiting moderation — ${item.kind} ${item.id}`}
            className="h-full w-full object-contain"
          />
        )}
      </div>

      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge mono size="sm">
            {item.kind}
          </Badge>
          <Badge mono size="sm" tone={toneFor(item.status)}>
            {item.status}
          </Badge>
          <Badge mono size="sm">
            {item.ownerType}
          </Badge>
        </div>
        <p className="font-mono text-xs break-all text-foreground-subtle">
          {item.id} · owner {item.ownerId}
        </p>
        {item.caption === null ? null : (
          <p className="text-xs text-foreground-muted">{item.caption}</p>
        )}
      </header>

      {canModerate ? (
        <div className="space-y-2">
          <form action={decisionAction} className="space-y-2">
            {csrfField}
            <input type="hidden" name="mediaId" value={item.id} />
            <input type="hidden" name="from" value={from} />
            <Input
              name="note"
              label="Note"
              hint="Required to reject. It is what an appeal points at."
              error={fieldError(decisionState, 'note')}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                name="status"
                value="approved"
                size="sm"
                loading={decisionPending}
              >
                Approve
              </Button>
              <Button
                type="submit"
                name="status"
                value="rejected"
                size="sm"
                variant="secondary"
                loading={decisionPending}
              >
                Reject
              </Button>
            </div>
          </form>
          <FormMessage state={decisionState} success="Decided." />

          <form action={deleteAction}>
            {csrfField}
            <input type="hidden" name="mediaId" value={item.id} />
            <input type="hidden" name="from" value={from} />
            <Button type="submit" size="sm" variant="ghost" loading={deletePending}>
              Delete outright
            </Button>
            <p className="pt-1 text-xs text-foreground-muted">
              Removes the objects too. A rejection keeps them as private evidence; this does not,
              and there is no undo.
            </p>
          </form>
          <FormMessage state={deleteState} success="Removed." />
        </div>
      ) : null}
    </article>
  );
}

function toneFor(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'approved') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'neutral';
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
