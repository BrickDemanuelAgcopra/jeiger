import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import type { EventState } from '@jeiger/contracts';
import { Badge } from './badge.js';
import { Card } from './card.js';
import { Icon, type IconName } from './icon.js';
import type { InvitationDecision } from './invitation-decision-bar.js';

const OUTCOME: Record<
  InvitationDecision,
  { icon: IconName; heading: string; wrapper: string; state: EventState }
> = {
  approve: {
    icon: 'check',
    heading: "You're in",
    wrapper: 'bg-success-soft text-success',
    // The event is not confirmed by one acceptance — it waits on the others.
    state: 'PartiallyAccepted',
  },
  counter: {
    icon: 'repeat',
    heading: 'Counter-proposal sent',
    wrapper: 'bg-uv-soft text-uv',
    state: 'Sent',
  },
  reject: {
    icon: 'x',
    heading: 'Declined',
    wrapper: 'bg-danger-soft text-danger',
    state: 'Cancelled',
  },
};

export interface InvitationOutcomeProps {
  decision: InvitationDecision;
  /** What happens next, in the caller's own words — it depends on the event. */
  children: ReactNode;
  /** Overrides the state badge, e.g. when a last acceptance confirms the event. */
  state?: EventState;
  actions?: ReactNode;
  className?: string;
}

/**
 * The confirmation screen after responding to an invitation (feature map §12).
 *
 * The heading and explanation sit inside an `<output>`, which carries an
 * implicit `role="status"`. The page does not navigate when a response is
 * submitted, so without a live region a screen-reader user acts and hears
 * nothing at all (WCAG 4.1.3 Status Messages). `class="contents"` keeps the
 * element out of the layout — it exists for the announcement, not the design.
 *
 * The icon is decorative — the heading says the same thing — and the state
 * badge is the honest one, not the optimistic one: accepting an invitation
 * moves the event to *partially accepted*, never straight to confirmed.
 */
export function InvitationOutcome({
  decision,
  children,
  state,
  actions,
  className,
}: InvitationOutcomeProps) {
  const outcome = OUTCOME[decision];

  return (
    <Card
      data-slot="invitation-outcome"
      className={cn('items-center gap-4 p-7 text-center', className)}
    >
      <span
        aria-hidden="true"
        className={cn('grid size-16 place-items-center rounded-full', outcome.wrapper)}
      >
        <Icon name={outcome.icon} className="size-7" />
      </span>
      <output className="contents">
        <h2 className="type-h2">{outcome.heading}</h2>
        <p className="type-body-sm max-w-90 text-pretty text-foreground-muted">{children}</p>
      </output>
      <Badge state={state ?? outcome.state} />
      {actions}
    </Card>
  );
}
