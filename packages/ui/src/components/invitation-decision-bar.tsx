'use client';

import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Button } from './button.js';
import { Icon } from './icon.js';

export type InvitationDecision = 'approve' | 'counter' | 'reject';

export interface InvitationDecisionBarProps {
  /**
   * Called on every press. Optional in form mode (`submitName`), where Approve
   * and Reject submit the form and Counter-propose only opens the caller's fields.
   */
  onDecide?: (decision: InvitationDecision) => void;
  /**
   * Form mode: Approve and Reject become submit buttons carrying
   * `name=submitName value=approve|reject`, so a Server Action form works before
   * hydration. Counter-propose stays `type="button"`.
   */
  submitName?: string;
  /** The three buttons' words, in the app's language. Default: the kit's English. */
  labels?: { approve?: string; counter?: string; reject?: string };
  /** Hide Approve or Reject — the server's form decides which answers exist. */
  canApprove?: boolean;
  canReject?: boolean;
  /** Counter-propose's disclosure state, when it opens fields rather than deciding. */
  counterExpanded?: boolean;
  /** The id of the fields Counter-propose opens. */
  counterControls?: string;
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
  submitName,
  labels,
  canApprove = true,
  canReject = true,
  counterExpanded,
  counterControls,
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
  /** A submit button in form mode; otherwise nothing extra, so the kit's markup is unchanged. */
  const submits = (value: 'approve' | 'reject') =>
    submitName === undefined ? {} : { type: 'submit' as const, name: submitName, value };
  /** The second row's buttons share the row; a lone one takes all of it. */
  const lone = canCounter !== canReject;

  return (
    <div data-slot="invitation-decision-bar" className={cn('grid grid-cols-2 gap-2.5', className)}>
      {canApprove ? (
        <Button
          size="xl"
          fullWidth
          disabled={busy}
          iconLeft={<Icon name="check" />}
          onClick={() => onDecide?.('approve')}
          className="col-span-2"
          {...submits('approve')}
        >
          {labels?.approve ?? (share ? `Approve · pay ${share}` : 'Approve')}
        </Button>
      ) : null}

      {canCounter ? (
        <Button
          size="lg"
          variant="secondary"
          fullWidth
          disabled={busy}
          iconLeft={<Icon name="repeat" />}
          onClick={() => onDecide?.('counter')}
          {...(submitName === undefined ? {} : { type: 'button' as const })}
          {...(counterExpanded === undefined ? {} : { 'aria-expanded': counterExpanded })}
          {...(counterControls === undefined ? {} : { 'aria-controls': counterControls })}
          className={lone ? 'col-span-2' : undefined}
        >
          {labels?.counter ?? 'Counter-propose'}
        </Button>
      ) : null}

      {canReject ? (
        <Button
          size="lg"
          variant="outline"
          fullWidth
          disabled={busy}
          iconLeft={<Icon name="x" />}
          onClick={() => onDecide?.('reject')}
          className={lone ? 'col-span-2' : undefined}
          {...submits('reject')}
        >
          {labels?.reject ?? 'Reject'}
        </Button>
      ) : null}
    </div>
  );
}
