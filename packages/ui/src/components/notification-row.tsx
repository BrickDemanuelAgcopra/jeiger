import type { ComponentProps, ElementType, ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export interface NotificationRowProps extends Omit<ComponentProps<'li'>, 'children' | 'title'> {
  title: string;
  body: string;
  /** Already formatted in the reader's locale. */
  receivedAt: string;
  /** The machine-readable instant, for `<time datetime>`. */
  receivedAtIso: string;
  /** `false` renders the unread treatment. */
  read: boolean;
  /** The item's deep link, if its template carried one. */
  href?: string | undefined;
  /** `next/link` in `apps/web`; defaults to `'a'`. */
  linkComponent?: ElementType;
  /** The trigger family, already translated. */
  category?: string | undefined;
  /** A "mark as read" control, rendered by the caller. */
  actions?: ReactNode;
  /** Copy for the unread marker's accessible name. Translated by the caller. */
  unreadLabel?: string;
}

/**
 * One inbox item (`NOT-1`, feature map §32 "in-app inbox").
 *
 * ## Unread is not only a dot
 *
 * The visual treatment is a coloured dot and a heavier weight, and neither
 * reaches a screen reader. So the dot carries an `sr-only` word — WCAG 1.4.1,
 * the same rule that makes `RatingStars` print its numeral.
 *
 * ## The whole row is not a link
 *
 * Only the title is. A row-sized link swallows the "mark as read" button inside
 * it — nested interactive content is invalid HTML and unpredictable with a
 * keyboard — and it makes the accessible name of the link the entire body text.
 */
export function NotificationRow({
  title,
  body,
  receivedAt,
  receivedAtIso,
  read,
  href,
  linkComponent,
  category,
  actions,
  unreadLabel = 'Unread',
  className,
  ...props
}: NotificationRowProps): React.JSX.Element {
  const Link = (linkComponent ?? 'a') as ElementType;

  return (
    <li
      className={cn(
        'flex items-start gap-3 rounded-lg border border-border px-3 py-2.5',
        read ? 'bg-surface' : 'bg-surface-muted',
        className,
      )}
      {...props}
    >
      {read ? (
        <span className="mt-1.5 size-2 shrink-0" />
      ) : (
        <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand">
          <span className="sr-only">{unreadLabel}</span>
        </span>
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn('type-body-sm text-foreground', read ? '' : 'font-semibold')}>
          {href === undefined ? (
            title
          ) : (
            <Link href={href} className="underline-offset-4 hover:underline">
              {title}
            </Link>
          )}
        </span>

        <span className="type-body-sm text-foreground-muted">{body}</span>

        <span className="flex items-center gap-2 type-caption text-foreground-subtle">
          <time dateTime={receivedAtIso}>{receivedAt}</time>
          {category === undefined ? null : <span>· {category}</span>}
        </span>
      </div>

      {actions === undefined ? null : <span className="shrink-0">{actions}</span>}
    </li>
  );
}
