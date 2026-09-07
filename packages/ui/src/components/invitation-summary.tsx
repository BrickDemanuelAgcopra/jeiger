import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { Icon, type IconName } from './icon.js';

export interface InvitationDetail {
  id: string;
  icon: IconName;
  /** Short field name — "When", "Venue", "Theme", "Scheme". */
  label: string;
  value: ReactNode;
}

export interface InvitationSummaryProps {
  details: readonly InvitationDetail[];
  className?: string;
}

/**
 * The what-you-are-being-invited-to block on the public invitation form
 * (feature map §12).
 *
 * A description list, not a stack of flex rows. The label/value relationship is
 * the whole point of this block — "When: Fri 20 Sep, 20:00 PT" — and `<dl>` is
 * what carries it to a screen reader; the imported design's `<div><span/><span/></div>`
 * reads as eight loose fragments in a row.
 *
 * The icons are decorative: each one duplicates the label beside it.
 */
export function InvitationSummary({ details, className }: InvitationSummaryProps) {
  return (
    <dl data-slot="invitation-summary" className={cn('grid', className)}>
      {details.map((detail) => (
        <div
          key={detail.id}
          className="flex items-center gap-3 border-b border-border py-2.5 last:border-b-0"
        >
          <Icon name={detail.icon} className="size-4 text-foreground-subtle" />
          <dt className="type-caption w-16 shrink-0 text-foreground-subtle">{detail.label}</dt>
          <dd className="type-body-sm min-w-0 flex-1 font-semibold">{detail.value}</dd>
        </div>
      ))}
    </dl>
  );
}
