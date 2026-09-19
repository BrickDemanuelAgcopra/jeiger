'use client';

/**
 * Turn one Share Date link off — feature map §15's "link security" (P74 ·
 * `DATE-6`; `permission.dating.manage`). The reason is written to
 * `admin_audit` in the transaction that revokes the link; anybody opening it
 * afterwards is told it has been turned off.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { revokeShareAction } from '@/actions/dating.actions';
import { FormMessage } from '@/components/form-message';

export function ShareRevokeForm({
  shareId,
  csrfField,
}: {
  readonly shareId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ readonly revoked: true }> | undefined,
    FormData
  >(revokeShareAction, undefined);

  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      {csrfField}
      <input type="hidden" name="shareId" value={shareId} />
      <Input
        name="reason"
        label="Reason"
        containerClassName="min-w-48"
        error={
          state !== undefined && !state.ok
            ? state.fieldErrors.find((entry) => entry.path === 'reason')?.message
            : undefined
        }
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Turn off
      </Button>
      <FormMessage state={state} success="Turned off. The link now says so." />
    </form>
  );
}
