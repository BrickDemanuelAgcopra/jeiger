'use client';

import { useId, type ReactNode } from 'react';
import { Button } from './button.js';
import { Icon } from './icon.js';

export interface SensitiveCoverLabels {
  /** Why the picture is covered. One sentence, and no accusation in it. */
  readonly notice: string;
  /** The control that uncovers it. */
  readonly reveal: string;
  /** What a screen reader hears in place of the covered picture. */
  readonly hidden: string;
}

export interface SensitiveCoverProps {
  /** Whether the viewer has asked to see it. Held by the caller, never here. */
  readonly revealed: boolean;
  readonly onReveal: () => void;
  readonly labels: SensitiveCoverLabels;
  /**
   * A heavily downscaled rung of the same picture, drawn blurred while the
   * cover is up. `undefined` draws a plain panel — which is what a video, or
   * an item whose thumbnail rung a deployment has renamed, gets.
   */
  readonly previewUrl?: string | undefined;
  /** The real picture. Rendered **only** once `revealed`. */
  readonly children: ReactNode;
  /**
   * Report, block, delete — whatever the surface knows the platform accepts.
   *
   * Rendered **below the frame in both states**, because acting on a
   * photograph must not require looking at it first: somebody who does not
   * want to see it is exactly the person most likely to want to report it.
   */
  readonly actions?: ReactNode;
  /** Sizing for the picture frame — an aspect ratio, a width, a radius. */
  readonly className?: string;
}

/**
 * The Private Detector's cover (`MED-1`; feature map §17 row 4, "nudity blur
 * w/ view-anyway/delete/block/report").
 *
 * ## It decides nothing
 *
 * Whether an item is covered is `media.sensitive`, written once when the item
 * was moderated and carried on every wire shape that draws it. This component
 * is handed that answer. It has no threshold, no detector name and no score —
 * `moderation_json` names what a model concluded about somebody's photograph
 * and is a moderator's to read (ADR-099 §9).
 *
 * ## The real picture's bytes do not arrive until they are asked for
 *
 * `children` is not rendered while the cover is up, so the covered state costs
 * one thumbnail and nothing else. Blurring the full-size image with a CSS
 * filter would have downloaded it, decoded it and put it one devtools toggle
 * away — which is not a cover, it is a curtain drawn over an open window.
 *
 * The preview is the ladder's **narrowest** rung under a heavy blur, so what a
 * viewer who has not asked ever receives is a few hundred bytes at thumbnail
 * resolution. That is the shape of the picture and not its content.
 *
 * ## "View anyway" is wholly a client affordance
 *
 * There is no reveal route, no acknowledgement record and no per-viewer state
 * on the server, so `revealed` is the caller's own React state and dies with
 * the page. Nothing here writes to storage: a reveal that survived a reload
 * would be a durable record, on the viewer's device, of which photographs they
 * chose to uncover — and nobody asked for that record to be kept.
 *
 * ## The cover is a control, not a control that hides one
 *
 * The blurred preview is `aria-hidden` — "a blurred rectangle" is not
 * information — and the reveal is a real `<button>` described by the notice,
 * so the keyboard and a screen reader reach it in the tab order without a
 * second focus stop for a sentence.
 */
export function SensitiveCover({
  revealed,
  onReveal,
  labels,
  previewUrl,
  children,
  actions,
  className,
}: SensitiveCoverProps): React.JSX.Element {
  const noticeId = useId();

  return (
    <div className="flex flex-col gap-2">
      {revealed ? (
        <div className={className} data-sensitive="revealed">
          {children}
        </div>
      ) : (
        <div
          className={`relative overflow-hidden rounded-md bg-surface-muted ${className ?? ''}`}
          data-sensitive="covered"
        >
          {previewUrl === undefined ? null : (
            <img
              src={previewUrl}
              alt=""
              aria-hidden="true"
              /*
               * `scale-110` because a blur samples past the edge of its source
               * and would otherwise leave a translucent border showing the
               * picture's own colours at the frame — a small leak, and an ugly
               * one.
               */
              className="pointer-events-none h-full w-full scale-110 object-cover blur-2xl select-none"
            />
          )}

          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface/50 p-3 text-center">
            <Icon name="eye-off" className="size-5 text-foreground-muted" aria-hidden="true" />
            <p id={noticeId} className="type-caption text-foreground-muted">
              {labels.notice}
            </p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={onReveal}
              aria-describedby={noticeId}
            >
              {labels.reveal}
            </Button>
            <span className="sr-only">{labels.hidden}</span>
          </div>
        </div>
      )}

      {actions}
    </div>
  );
}
