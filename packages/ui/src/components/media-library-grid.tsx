'use client';

import { useId, useState, type ReactNode } from 'react';
import { Icon } from './icon.js';
import { IconButton } from './icon-button.js';
import { SensitiveCover } from './sensitive-cover.js';

export interface MediaLibraryItem {
  readonly id: string;
  /** Already resolved by the caller — this component fetches nothing. */
  readonly url: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly srcSet?: string | undefined;
  /** `pending` and `rejected` items are the owner's own, and are shown as such. */
  readonly status: 'pending' | 'approved' | 'rejected';
  /** What it is, for the alt text. The caller supplies something honest. */
  readonly alt: string;
  /**
   * The Private Detector covered this one (`MED-1`, P85a).
   *
   * Covered **in its owner's own library too**, and that is deliberate: this
   * grid is often open on a shared screen, and the owner already knows what
   * they uploaded. They are also the one person here who can act on it — the
   * remove control beside it is `DELETE /media/:id`, which is §17 row 4's
   * "delete".
   */
  readonly sensitive?: boolean | undefined;
  /** The narrowest rung, which is what the cover draws blurred. */
  readonly previewUrl?: string | undefined;
}

export interface MediaLibraryGridProps {
  items: readonly MediaLibraryItem[];
  /** Called with the **complete** new order — the API rejects a partial list. */
  onReorder: (mediaIds: readonly string[]) => void;
  onRemove?: (mediaId: string) => void;
  /** Every label, already translated. */
  labels: {
    readonly gridLabel: string;
    readonly moveEarlier: string;
    readonly moveLater: string;
    readonly remove: string;
    readonly position: string;
    readonly pending: string;
    readonly rejected: string;
    readonly empty: string;
    /** The cover's three strings (`MED-1`). Absent leaves every item uncovered. */
    readonly sensitiveNotice?: string;
    readonly sensitiveReveal?: string;
    readonly sensitiveHidden?: string;
  };
  /** An upload control, rendered by the caller after the last item. */
  uploader?: ReactNode;
  disabled?: boolean;
}

/**
 * A reorderable media library (`PROF-1`, feature map §2 "upload, reorder,
 * reuse library").
 *
 * ## Reordering works from the keyboard, and that is the whole design
 *
 * WCAG 2.1.1 has no exception for drag-and-drop: a reorder that can only be
 * done by dragging is a feature some people cannot use at all, and WCAG 2.5.7
 * (Dragging Movements) says a dragging action needs a single-pointer
 * alternative. So the primitive here is a pair of **buttons per item** — move
 * earlier, move later — and dragging, if a surface adds it later, is the
 * enhancement on top rather than the mechanism.
 *
 * Two buttons are also what makes the operation announceable: each one names
 * the item and the direction, and the live region says where it landed. A drag
 * handle announces "draggable" and then nothing.
 *
 * ## The order is reported whole
 *
 * `PATCH /galleries/:ownerType/:ownerId/order` takes **every** item and rejects
 * a partial list, because "applying one would silently push whatever it omitted
 * to the end, and a server cannot tell a stale client from a deliberate
 * subset". So `onReorder` is handed the complete sequence, not a move.
 *
 * ## Moderation state is visible to the owner
 *
 * The gallery shows a manager their own pending and rejected uploads — "a photo
 * held for moderation that vanished from its owner's own gallery looks like a
 * lost upload". They are labelled rather than hidden, and rejected ones are
 * still removable.
 */
export function MediaLibraryGrid({
  items,
  onReorder,
  onRemove,
  labels,
  uploader,
  disabled = false,
}: MediaLibraryGridProps): React.JSX.Element {
  const statusId = useId();
  const [announcement, setAnnouncement] = useState('');
  /*
   * Which covered items the owner has asked to see. This page view only —
   * there is no reveal route and nothing writes it down (P85f).
   */
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());

  const coverLabels =
    labels.sensitiveNotice === undefined ||
    labels.sensitiveReveal === undefined ||
    labels.sensitiveHidden === undefined
      ? undefined
      : {
          notice: labels.sensitiveNotice,
          reveal: labels.sensitiveReveal,
          hidden: labels.sensitiveHidden,
        };

  const move = (index: number, delta: number): void => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;

    const next = [...items];
    const [moved] = next.splice(index, 1);
    if (moved === undefined) return;
    next.splice(target, 0, moved);

    onReorder(next.map((entry) => entry.id));
    setAnnouncement(
      labels.position.replace('{name}', moved.alt).replace('{position}', String(target + 1)),
    );
  };

  if (items.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <p className="type-body-sm text-foreground-muted">{labels.empty}</p>
        {uploader}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/*
        An `<ol>`, because the order is the point: a screen reader says "3 of 6"
        and the numbering is the thing being edited.
      */}
      <ol aria-label={labels.gridLabel} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {items.map((item, index) => (
          <li
            key={item.id}
            className="relative flex flex-col gap-2 overflow-hidden rounded-lg border border-border bg-surface p-2"
          >
            <div className="relative aspect-square overflow-hidden rounded-md bg-surface-muted">
              {item.url === undefined ? null : item.sensitive === true &&
                coverLabels !== undefined &&
                !revealed.has(item.id) ? (
                <SensitiveCover
                  revealed={false}
                  onReveal={() => {
                    setRevealed((current) => new Set(current).add(item.id));
                  }}
                  previewUrl={item.previewUrl}
                  className="h-full w-full"
                  labels={coverLabels}
                >
                  {null}
                </SensitiveCover>
              ) : (
                <img
                  alt={item.alt}
                  src={item.url}
                  {...(item.srcSet === undefined ? {} : { srcSet: item.srcSet })}
                  {...(item.width === undefined ? {} : { width: item.width })}
                  {...(item.height === undefined ? {} : { height: item.height })}
                  sizes="(min-width: 40em) 30vw, 45vw"
                  className="h-full w-full object-cover"
                />
              )}

              {item.status === 'approved' ? null : (
                <span className="absolute inset-x-1 bottom-1 rounded bg-surface/90 px-1.5 py-0.5 type-caption text-foreground-muted">
                  {item.status === 'pending' ? labels.pending : labels.rejected}
                </span>
              )}
            </div>

            <div className="flex items-center justify-between gap-1">
              <span className="type-caption tabular-nums text-foreground-subtle">{index + 1}</span>

              <span className="flex items-center gap-1">
                <IconButton
                  label={labels.moveEarlier.replace('{name}', item.alt)}
                  size="sm"
                  variant="ghost"
                  disabled={disabled || index === 0}
                  onClick={() => {
                    move(index, -1);
                  }}
                >
                  <Icon name="chevron-left" aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={labels.moveLater.replace('{name}', item.alt)}
                  size="sm"
                  variant="ghost"
                  disabled={disabled || index === items.length - 1}
                  onClick={() => {
                    move(index, 1);
                  }}
                >
                  <Icon name="chevron-right" aria-hidden="true" />
                </IconButton>
                {onRemove === undefined ? null : (
                  <IconButton
                    label={labels.remove.replace('{name}', item.alt)}
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => {
                      onRemove(item.id);
                    }}
                  >
                    <Icon name="trash-2" aria-hidden="true" />
                  </IconButton>
                )}
              </span>
            </div>
          </li>
        ))}
      </ol>

      {uploader}

      {/*
        Where an item landed. `polite` rather than `assertive`: the move is not
        urgent, and interrupting whatever is being read to say "photo 3 of 6"
        would be worse than waiting a beat.
      */}
      <output id={statusId} aria-live="polite" className="sr-only">
        {announcement}
      </output>
    </div>
  );
}
