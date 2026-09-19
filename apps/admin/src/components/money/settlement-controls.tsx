'use client';

/**
 * The per-settlement controls on Money ▸ Cost-Share Settlements (P77). Offered
 * only when the API's `actions` say the move would be accepted and the operator
 * holds its permission; the action and the API check both again.
 */

import { useActionState } from 'react';
import { Button } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  cancelSettlementAction,
  refundSettlementAction,
  releaseSettlementAction,
  retrySettlementPayoutAction,
} from '@/actions/settlements.actions';
import { FormMessage } from '@/components/form-message';
import type { SettlementDecision } from '@/lib/settlement-decisions';

type Result = ActionResult<{ id: string }> | undefined;
type Action = (previous: Result, form: FormData) => Promise<ActionResult<{ id: string }>>;

const CONTROLS = {
  release: { action: releaseSettlementAction, label: 'Release hold' },
  payout: { action: retrySettlementPayoutAction, label: 'Retry payout' },
  refund: { action: refundSettlementAction, label: 'Refund all' },
  cancel: { action: cancelSettlementAction, label: 'Cancel settlement' },
} as const satisfies Record<SettlementDecision, { action: Action; label: string }>;

export type SettlementControlKind = keyof typeof CONTROLS;

export function SettlementControl({
  kind,
  settlementId,
  subject,
  csrfField,
}: {
  readonly kind: SettlementControlKind;
  readonly settlementId: string;
  /** What the button acts on, for its accessible name. */
  readonly subject: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const control = CONTROLS[kind];
  const [state, submit, pending] = useActionState<Result, FormData>(control.action, undefined);
  return (
    <form action={submit} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="settlementId" value={settlementId} />
      <Button
        type="submit"
        size="sm"
        variant={kind === 'refund' || kind === 'cancel' ? 'danger' : 'secondary'}
        loading={pending}
        aria-label={`${control.label}: ${subject}`}
      >
        {control.label}
      </Button>
      {/* Success redirects with `?done=` and the page says it; only a refusal lands here. */}
      <FormMessage state={state} />
    </form>
  );
}
