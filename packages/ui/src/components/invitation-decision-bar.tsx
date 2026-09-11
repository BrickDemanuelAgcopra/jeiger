'use client';

import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Button } from './button.js';
import { Icon } from './icon.js';

export type InvitationDecision = 'approve' | 'counter' | 'reject';

export interface InvitationDecisionBarProps {
  onDecide: (decision: InvitationDecision) => void;
  /** The invitee's own share, in minor units — shown on the Approve button. */
  shareMinor?: number;
  currency?: string;
  /**
   * Hide Counter-propose. The round limit is
   * `event.counter_proposal_max_rounds` (PDD §21) and is resolved by the
   * caller — a component never decides whether a round remains.
   */
  canCounter?: boolean;
  /** Disable everything while a decision is in flight. */
  busy?: boolean;
  className?: string;
  locale?: string;
}

/**
 * Approve / Counter-propose / Reject on the public invitation form
 * (feature map §12).
 *
 * Approve carries the amount, because it is the one control that commits the
 * reader to money and the number must not be a paragraph away from it
 * (WCAG 3.3.2). No charge happens on approval — the share is captured only when
 * the event confirms (PDD §8.3) — which the caller states in the note beneath.
 *
 * Reject is `outline`, not `danger`: declining an invitation is an ordinary
 * choice, and painting it red reads as a warning about the reader rather than a
 * description of the action.
 */
export function InvitationDecisionBar({
  onDecide,
  shareMinor,
  currency,
  canCounter = true,
  busy,
  className,
  locale,
}: InvitationDecisionBarProps) {
  const share =
    shareMinor !== undefined && currency !== undefined
      ? formatMoney(shareMinor, currency, locale)
      : null;

  return (
    <div data-slot="invitation-decision-bar" className={cn('grid grid-cols-2 gap-2.5', className)}>
      <Button
        size="xl"
        fullWidth
        disabled={busy}
        iconLeft={<Icon name="check" />}
        onClick={() => onDecide('approve')}
        className="col-span-2"
      >
        {share ? `Approve · pay ${share}` : 'Approve'}
      </Button>

      {canCounter ? (
        <Button
          size="lg"
          variant="secondary"
          fullWidth
          disabled={busy}
          iconLeft={<Icon name="repeat" />}
          onClick={() => onDecide('counter')}
        >
          Counter-propose
        </Button>
      ) : null}

      <Button
        size="lg"
        variant="outline"
        fullWidth
        disabled={busy}
        iconLeft={<Icon name="x" />}
        onClick={() => onDecide('reject')}
        className={canCounter ? undefined : 'col-span-2'}
      >
        Reject
      </Button>
    </div>
  );
}
