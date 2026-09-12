'use client';

/**
 * Deciding a product in the moderation queue (`BIZ-6`, feature map §7).
 *
 * The note is stored on the row rather than only in `admin_audit`, because the
 * audit trail is for auditors and this is for the person who has to fix the
 * product — they see it on their own dashboard. A queue that refuses things
 * without saying why produces a support ticket per decision.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { decideProductAction } from '@/actions/businesses.actions';
import { FormMessage } from '@/components/form-message';

export function ProductDecision({
  productId,
  csrfField,
}: {
  readonly productId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ id: string; status: string }> | undefined,
    FormData
  >(decideProductAction, undefined);

  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="productId" value={productId} />
      <Input
        name="note"
        label="Note"
        hint="Required to reject. The owner sees it on their dashboard."
        error={fieldError(state, 'note')}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="status" value="active" size="sm" loading={pending}>
          Approve
        </Button>
        <Button
          type="submit"
          name="status"
          value="rejected"
          size="sm"
          variant="ghost"
          loading={pending}
        >
          Reject
        </Button>
      </div>
      <FormMessage state={state} success="Decided." />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
