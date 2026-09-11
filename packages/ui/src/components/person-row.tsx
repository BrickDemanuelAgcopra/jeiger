import type { ComponentProps, ElementType, ReactNode } from 'react';
import { Avatar } from './avatar.js';
import { cn } from '../lib/cn.js';

export interface PersonRowProps extends Omit<ComponentProps<'li'>, 'children' | 'title'> {
  /** What to call them. Never empty — the caller substitutes a fallback. */
  name: string;
  /** A line under the name: a distance, a mutual count, when they followed. */
  detail?: string | undefined;
  /** Their photo, if the viewer may see one. */
  imageUrl?: string | undefined;
  /** Where the name links to. Omitted renders plain text. */
  href?: string | undefined;
  /** `next/link` in `apps/web`; defaults to `'a'`, like `BusinessCard`. */
  linkComponent?: ElementType;
  /** Badges, rendered by the caller so this component needs no badge vocabulary. */
  badges?: ReactNode;
  /** Buttons — accept, decline, follow, block. Rendered by the caller. */
  actions?: ReactNode;
}

/**
 * One person in a list — friends, requests, followers, nearby, participants
 * (`SOC-1`, feature map §19).
 *
 * ## The actions are labelled with the name, by the caller
 *
 * A list of twenty rows each containing a button called "Accept" gives a screen
 * reader twenty identical buttons and no way to tell them apart. This component
 * does not generate those labels — it cannot, because the wording is localised
 * — but it puts the name in a stable place so a caller can reference it, and
 * every call site in `apps/web` passes `aria-label` naming the person.
 *
 * ## It resolves nothing
 *
 * No avatar fetch, no profile read, no badge lookup. A row is handed a name, a
 * URL and some nodes. That is what lets one component serve six lists whose
 * data comes from five different endpoints.
 */
export function PersonRow({
  name,
  detail,
  imageUrl,
  href,
  linkComponent,
  badges,
  actions,
  className,
  ...props
}: PersonRowProps): React.JSX.Element {
  const Link = (linkComponent ?? 'a') as ElementType;

  return (
    <li
      className={cn(
        'flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2',
        className,
      )}
      {...props}
    >
      <Avatar name={name} {...(imageUrl === undefined ? {} : { src: imageUrl })} />

      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          {href === undefined ? (
            <span className="truncate type-body-sm font-medium text-foreground">{name}</span>
          ) : (
            <Link
              href={href}
              className="truncate type-body-sm font-medium text-foreground underline-offset-4 hover:underline"
            >
              {name}
            </Link>
          )}
          {badges}
        </span>
        {detail === undefined ? null : (
          <span className="truncate type-caption text-foreground-muted">{detail}</span>
        )}
      </div>

      {actions === undefined ? null : (
        <span className="flex shrink-0 items-center gap-2">{actions}</span>
      )}
    </li>
  );
}
