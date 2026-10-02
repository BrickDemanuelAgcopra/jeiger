'use client';

/**
 * The two decisions §40 Advertising gives the platform beyond the offer
 * itself (P101j): ending a contract (withdrawing an offer, or ending an
 * accepted one) with a note for the organization, and deciding a creative
 * variant in review. Each is drawn only where the contracts' transition table
 * allows it for an administrator, and only to somebody holding
 * `permission.ad.manage` — the rest read a sentence saying so.
 */

import type { AdContractStatus, AdCreativeVariantStatus } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { decideCreativeAction, endContractAction } from '@/actions/enterprise-ads.actions';
import { FormMessage } from '@/components/form-message';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import { contractEndable, creativeDecisionsFrom } from '@/lib/enterprise-ads-consoles';

const NEEDS_MANAGE = (
  <p className="text-sm text-foreground-muted">
    Deciding needs <code>permission.ad.manage</code>.
  </p>
);

export function ContractEndForm({
  contractId,
  status,
  canManage,
  csrfField,
}: {
  readonly contractId: string;
  readonly status: AdContractStatus;
  readonly canManage: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm<never>(endContractAction);
  if (!canManage) return NEEDS_MANAGE;
  if (!contractEndable(status)) {
    return <p className="text-sm text-foreground-muted">An ended contract takes no decision.</p>;
  }
  return (
    <form {...formProps} className="space-y-3" aria-label="End this contract">
      {csrfField}
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="from" value={status} />
      <Input
        name="note"
        label="Why, for the organization"
        hint="Kept on the contract and in the audit log."
        maxLength={500}
        error={fieldErrorOf(result, 'note')}
        required
      />
      <FormMessage state={result} />
      <Button type="submit" variant="danger" loading={pending} data-testid="contract-end">
        {status === 'offered' ? 'Withdraw the offer' : 'End the contract'}
      </Button>
    </form>
  );
}

const DECISION_LABELS = { approve: 'Approve', reject: 'Reject', retire: 'Retire' } as const;

export function CreativeDecisionForm({
  variantId,
  status,
  canManage,
  csrfField,
}: {
  readonly variantId: string;
  readonly status: AdCreativeVariantStatus;
  readonly canManage: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm<never>(decideCreativeAction);
  const decisions = creativeDecisionsFrom(status);
  if (!canManage) return NEEDS_MANAGE;
  if (decisions.length === 0) {
    return (
      <p className="text-sm text-foreground-muted">
        A variant that is {status.replaceAll('_', ' ')} takes no decision here.
      </p>
    );
  }
  return (
    <form {...formProps} className="space-y-3" aria-label="Decide on this variant">
      {csrfField}
      <input type="hidden" name="variantId" value={variantId} />
      <input type="hidden" name="from" value={status} />
      <Input
        name="note"
        label="Note to the organization"
        hint="Required to reject or retire, so the organization can fix it."
        maxLength={500}
        error={fieldErrorOf(result, 'note')}
      />
      <FormMessage state={result} />
      <div className="flex flex-wrap gap-2">
        {decisions.map((decision) => (
          <Button
            key={decision}
            type="submit"
            name="decision"
            value={decision}
            variant={decision === 'approve' ? 'primary' : 'secondary'}
            loading={pending}
            data-testid={`creative-${decision}`}
          >
            {DECISION_LABELS[decision]}
          </Button>
        ))}
      </div>
    </form>
  );
}
