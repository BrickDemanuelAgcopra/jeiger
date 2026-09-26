'use client';

/**
 * One move on one support request (TASK-092i). The page draws one of these per
 * target status in `supportMoves(status)` — the service's own transition table —
 * so a closed request has no control and an open one is never offered "Return
 * to the queue".
 */

import { useActionState } from 'react';
import { Button } from '@jeiger/ui';
import type { SupportRequestStatus } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { moveSupportRequestAction } from '@/actions/support.actions';
import { FormMessage } from '@/components/form-message';
import { SUPPORT_MOVE_LABELS } from '@/lib/value-driver-consoles';

export function SupportMoveForm({
  csrfField,
  requestId,
  subject,
  to,
  filter,
}: {
  readonly csrfField: React.ReactNode;
  readonly requestId: string;
  readonly subject: string;
  readonly to: SupportRequestStatus;
  /** The queue filter in force, so the redirect keeps it. */
  readonly filter: SupportRequestStatus | undefined;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    moveSupportRequestAction,
    undefined,
  );
  return (
    <form action={action} className="inline-flex flex-col gap-1">
      {csrfField}
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="status" value={to} />
      {filter === undefined ? null : <input type="hidden" name="filter" value={filter} />}
      <Button
        type="submit"
        size="sm"
        variant={to === 'closed' ? 'secondary' : 'primary'}
        loading={pending}
        aria-label={`${SUPPORT_MOVE_LABELS[to]}: ${subject}`}
      >
        {SUPPORT_MOVE_LABELS[to]}
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
