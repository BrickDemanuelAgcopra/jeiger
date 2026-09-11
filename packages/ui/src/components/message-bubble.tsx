import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export interface MessageBubbleProps extends Omit<ComponentProps<'li'>, 'children'> {
  /** What was said. Rendered through React, so it is escaped. */
  body: string;
  /** Whose it is. Decides the side and the colour, and nothing else. */
  mine: boolean;
  /** The sender's name. Omitted on your own messages, and on a run of one person's. */
  author?: string | undefined;
  /** Already formatted in the reader's locale by the caller. */
  sentAt: string;
  /** The machine-readable instant, for `<time datetime>`. */
  sentAtIso: string;
  /** `true` renders the tombstone rather than the body. */
  deleted?: boolean;
  /** Copy for the tombstone. Translated by the caller. */
  deletedLabel?: string;
  /** Attachments, rendered by the caller — this component does not resolve media. */
  attachments?: ReactNode;
  /** Actions (delete, report), rendered by the caller. */
  actions?: ReactNode;
}

/**
 * One message in a thread (`SOC-1`, feature map §19).
 *
 * ## An `<li>`, because a thread is a list
 *
 * The thread is an `<ol>` and each message is an item, so a screen reader says
 * how many there are and which one it is on. A stack of `<div>`s says nothing,
 * and the version with `role="list"` bolted on is the version that also needs
 * `role="listitem"` on every child to work at all.
 *
 * ## Who said it is text, not a colour and a side
 *
 * Alignment and background carry the sender visually, and neither reaches a
 * screen reader or survives a high-contrast mode. So every bubble carries an
 * author name in its accessible text even when the visual design omits it on a
 * run of consecutive messages — `sr-only` when it is not drawn.
 *
 * ## A deleted message is a tombstone, not a gap
 *
 * `deletedAt` on the wire means the row survives with its body cleared. A
 * thread that silently closed the gap would make a conversation unreadable to
 * the person still in it, and would hide that something was removed.
 */
export function MessageBubble({
  body,
  mine,
  author,
  sentAt,
  sentAtIso,
  deleted = false,
  deletedLabel = 'This message was deleted',
  attachments,
  actions,
  className,
  ...props
}: MessageBubbleProps): React.JSX.Element {
  return (
    <li
      className={cn('flex w-full flex-col gap-1', mine ? 'items-end' : 'items-start', className)}
      {...props}
    >
      <div
        className={cn(
          'flex w-fit max-w-[85%] flex-col gap-1 rounded-2xl px-3 py-2 sm:max-w-130',
          mine ? 'bg-brand text-brand-foreground' : 'bg-surface-muted text-foreground',
          deleted && 'italic text-foreground-subtle',
        )}
      >
        {/* Always present, drawn only when the caller asked for it. */}
        <span className={cn('type-caption font-medium', author === undefined && 'sr-only')}>
          {author ?? (mine ? 'You' : 'They')}
        </span>

        {deleted ? (
          <span className="type-body-sm">{deletedLabel}</span>
        ) : (
          <span className="whitespace-pre-wrap break-words type-body-sm">{body}</span>
        )}

        {deleted ? null : attachments}
      </div>

      <div className="flex items-center gap-2 type-caption text-foreground-subtle">
        <time dateTime={sentAtIso}>{sentAt}</time>
        {actions}
      </div>
    </li>
  );
}
