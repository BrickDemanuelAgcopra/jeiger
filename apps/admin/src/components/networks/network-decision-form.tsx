'use client';

/**
 * A network's decision (P100g): one note, one button per decision its status
 * allows. Dispatched from `onSubmit` in a transition so a refusal keeps the
 * note typed (P88e — React resets a `<form action>` after it settles), with
 * `action` kept for no-JS.
 */

import type { NetworkStatus } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { decideNetworkAction } from '@/actions/networks.actions';
import { FormMessage } from '@/components/form-message';
import { useKeptForm } from '@/components/use-kept-form';
import { NETWORK_DECISION_LABELS, networkDecisionsFrom } from '@/lib/network-consoles';

export function NetworkDecisionForm({
  networkId,
  status,
  csrfField,
  canDecide,
}: {
  readonly networkId: string;
  readonly status: NetworkStatus;
  readonly csrfField: React.ReactNode;
  readonly canDecide: boolean;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm<never>(decideNetworkAction);
  const decisions = networkDecisionsFrom(status);

  if (!canDecide) {
    return (
      <p className="text-sm text-foreground-muted">
        Deciding on a network needs <code>permission.enterprise.manage</code>.
      </p>
    );
  }
  if (decisions.length === 0) {
    return (
      <p className="text-sm text-foreground-muted">
        A {status} network takes no decision: it is final.
      </p>
    );
  }

  return (
    <form {...formProps} className="space-y-3" aria-label="Decide on this network">
      {csrfField}
      <input type="hidden" name="networkId" value={networkId} />
      <input type="hidden" name="from" value={status} />
      <Input
        name="note"
        label="Note to the network’s admins"
        hint="Optional. It is kept on the network with the decision, and in the audit log."
        maxLength={2_000}
      />
      <div className="flex flex-wrap gap-2">
        {decisions.map((decision) => (
          <Button
            key={decision}
            type="submit"
            name="decision"
            value={decision}
            size="sm"
            disabled={pending}
            variant={
              decision === 'approve' || decision === 'reinstate'
                ? 'primary'
                : decision === 'reject'
                  ? 'danger'
                  : 'secondary'
            }
          >
            {NETWORK_DECISION_LABELS[decision]}
          </Button>
        ))}
      </div>
      <FormMessage state={result} />
    </form>
  );
}
