'use client';

/**
 * Suspend or reinstate an organization (P101f), with a note kept on it and in
 * the audit log. The buttons are the decisions the contracts' source table
 * allows from this status; without `permission.enterprise.manage` a sentence
 * names the key instead.
 */

import type { OrganizationStatus } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { decideOrganizationAction } from '@/actions/organizations.actions';
import { FormMessage } from '@/components/form-message';
import { useKeptForm } from '@/components/use-kept-form';
import {
  ORGANIZATION_DECISION_LABELS,
  organizationDecisionsFrom,
} from '@/lib/organization-consoles';

export function OrganizationDecisionForm({
  organizationId,
  status,
  csrfField,
  canDecide,
}: {
  readonly organizationId: string;
  readonly status: OrganizationStatus;
  readonly csrfField: React.ReactNode;
  readonly canDecide: boolean;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm<never>(decideOrganizationAction);
  const decisions = organizationDecisionsFrom(status);

  if (!canDecide) {
    return (
      <p className="text-sm text-foreground-muted">
        Suspending or reinstating an organization needs <code>permission.enterprise.manage</code>.
      </p>
    );
  }
  if (decisions.length === 0) {
    return (
      <p className="text-sm text-foreground-muted">
        A {status} organization takes no decision: it is final.
      </p>
    );
  }

  return (
    <form {...formProps} className="space-y-3" aria-label="Decide on this organization">
      {csrfField}
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="from" value={status} />
      <Input
        name="note"
        label="Note to the organization’s team"
        hint="Optional. It is kept on the organization with the decision, and in the audit log."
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
            variant={decision === 'reinstate' ? 'primary' : 'danger'}
          >
            {ORGANIZATION_DECISION_LABELS[decision]}
          </Button>
        ))}
      </div>
      <FormMessage state={result} />
    </form>
  );
}
