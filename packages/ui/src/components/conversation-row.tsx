import type { ComponentProps, ElementType, ReactNode } from 'react';
import { Avatar } from './avatar.js';
import { cn } from '../lib/cn.js';

export interface ConversationRowProps extends Omit<ComponentProps<'li'>, 'children' | 'title'> {
  /** Who or what the thread is with. Never empty — the caller substitutes. */
  title: string;
  /** The last message, truncated by the caller if it wishes. */
  preview?: string | undefined;
  /** Already formatted in the reader's locale. */
  activeAt?: string | undefined;
  activeAtIso?: string | undefined;
  /** `0` renders no badge. Derived from the read cursor, not a stored counter. */
  unreadCount: number;
  /** Where the thread lives. */
  href: string;
  linkComponent?: ElementType;
  imageUrl?: string | undefined;
  muted?: boolean;
  archived?: boolean;
  /** Copy for the states, already translated with `{count}` substituted. */
  labels: {
    readonly unread: string;
    readonly muted: string;
    readonly archived: string;
  };
  actions?: ReactNode;
}

/**
 * One thread in the conversation list (`SOC-1`, feature map §19).
 *
 * ## `unreadCount` is derived, and the badge says so
 *
 * The API counts from the timeline against `lastReadAt` rather than keeping a
 * stored counter, "because a stored counter and a read cursor are two facts
 * that can disagree and the cursor is the one a client can prove". The badge
 * renders whatever arrives and never increments it locally.
 *
 * ## Muted and archived are per participant, and both are stated in words
 *
 * A dimmed row and a small bell-with-a-slash are visual only. Each state gets
 * an `sr-only` word beside its glyph, because "why is this one grey" is not a
 * question a screen reader can answer from the styling.
 */
export function ConversationRow({
  title,
  preview,
  activeAt,
  activeAtIso,
  unreadCount,
  href,
  linkComponent,
  imageUrl,
  muted = false,
  archived = false,
  labels,
  actions,
  className,
  ...props
}: ConversationRowProps): React.JSX.Element {
  const Link = (linkComponent ?? 'a') as ElementType;

  return (
    <li
      className={cn(
        'flex items-center gap-3 rounded-lg border border-border px-3 py-2.5',
        archived ? 'bg-surface-muted' : 'bg-surface',
        className,
      )}
      {...props}
    >
      <Avatar name={title} {...(imageUrl === undefined ? {} : { src: imageUrl })} />

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <Link
            href={href}
            className={cn(
              'truncate type-body-sm text-foreground underline-offset-4 hover:underline',
              unreadCount > 0 && 'font-semibold',
            )}
          >
            {title}
          </Link>

          {activeAt === undefined ? null : (
            <time
              className="ml-auto shrink-0 type-caption text-foreground-subtle"
              {...(activeAtIso === undefined ? {} : { dateTime: activeAtIso })}
            >
              {activeAt}
            </time>
          )}
        </span>

        {preview === undefined ? null : (
          <span className="truncate type-caption text-foreground-muted">{preview}</span>
        )}

        <span className="flex items-center gap-2 type-caption text-foreground-subtle">
          {unreadCount > 0 ? (
            <span className="rounded-full bg-brand px-1.5 py-0.5 text-brand-foreground tabular-nums">
              {unreadCount}
              <span className="sr-only"> {labels.unread}</span>
            </span>
          ) : null}
          {muted ? <span>{labels.muted}</span> : null}
          {archived ? <span>{labels.archived}</span> : null}
        </span>
      </div>

      {actions === undefined ? null : <span className="shrink-0">{actions}</span>}
    </li>
  );
}
