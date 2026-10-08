'use client';

/**
 * Partnerships/Affiliates' forms and buttons (TASK-106l · `MON-4`). Each
 * control is drawn from the contracts' tables (`lib/partner-consoles.ts`), so
 * a press the service would refuse is not offered; the service still judges
 * it under its row lock, and its refusal is shown here. Forms whose refusal is
 * expected dispatch from `onSubmit` (`useKeptForm`, P88e) and keep their boxes.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import {
  AFFILIATE_ATTRIBUTION_MODELS,
  AFFILIATE_COOKIE_WINDOW_MAX_DAYS,
  AFFILIATE_COOKIE_WINDOW_MIN_DAYS,
  AFFILIATE_TARGET_KINDS,
  PARTNER_KINDS,
  type AffiliateLink,
  type Partner,
  type PartnerContract,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createContractAction,
  createLinkAction,
  createPartnerAction,
  disableLinkAction,
  recordOrderingStatementAction,
  retryPayoutAction,
  transitionContractAction,
  transitionPartnerAction,
  updatePartnerAction,
  type PartnerSaved,
} from '@/actions/partners.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  CONTRACT_ACTION_LABELS,
  PARTNER_ACTION_LABELS,
  PARTNER_KIND_LABELS,
  contractActionsFor,
  partnerActionsFor,
  reasonNeededFor,
  STATEMENT_LINE_FORMAT,
} from '@/lib/partner-consoles';

type Result = ActionResult<PartnerSaved> | undefined;

/** Register a partner, or edit its name, site and notes (the kind and who it is never change). */
export function PartnerForm({
  partner,
  csrfField,
}: {
  /** Absent to register a new one. */
  readonly partner?: Partner;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const creating = partner === undefined;
  const { result, pending, formProps } = useKeptForm(
    creating ? createPartnerAction : updatePartnerAction,
  );
  const id = creating ? 'new-partner' : `partner-${partner.id}`;
  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={creating ? 'Register a partner' : `Edit ${partner.name}`}
    >
      {csrfField}
      {creating ? null : <input type="hidden" name="partnerId" value={partner.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        {creating ? (
          <Select
            id={`${id}-kind`}
            name="kind"
            label="Kind"
            defaultValue="affiliate"
            options={PARTNER_KINDS.map((kind) => ({
              value: kind,
              label: PARTNER_KIND_LABELS[kind],
            }))}
            hint={selectError(fieldErrorOf(result, 'kind'), 'Never changes once registered.')}
          />
        ) : null}
        <Input
          id={`${id}-name`}
          name="name"
          label="Name"
          required
          maxLength={120}
          defaultValue={partner?.name}
          error={fieldErrorOf(result, 'name')}
        />
        {creating ? (
          <>
            <Input
              id={`${id}-country`}
              name="country"
              label="Country"
              mono
              required
              maxLength={2}
              hint="Where the partner is paid and taxed, e.g. CA."
              error={fieldErrorOf(result, 'country')}
            />
            <Input
              id={`${id}-business`}
              name="businessId"
              label="Business id (optional)"
              mono
              hint="When the partner is a business on JEIGER: it then links from its own dashboard, and its own sales never earn."
              error={fieldErrorOf(result, 'businessId')}
            />
            <Input
              id={`${id}-user`}
              name="userId"
              label="Account id (optional)"
              mono
              hint="When the partner is one person’s account: that account’s own purchases never earn."
              error={fieldErrorOf(result, 'userId')}
            />
          </>
        ) : null}
        <Input
          id={`${id}-website`}
          name="website"
          label="Website (optional)"
          mono
          defaultValue={partner?.website ?? undefined}
          hint="https:// only."
          error={fieldErrorOf(result, 'website')}
        />
      </div>
      <TextareaField
        id={`${id}-notes`}
        name="notes"
        label="Notes (optional)"
        rows={2}
        maxLength={2000}
        defaultValue={partner?.notes ?? undefined}
        hint="For administrators only; a business partner never sees them."
        error={fieldErrorOf(result, 'notes')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          {creating ? 'Register partner' : 'Save partner'}
        </Button>
        <FormMessage state={result} success={creating ? undefined : 'Saved.'} />
      </div>
    </form>
  );
}

/**
 * Activate, suspend, reinstate, terminate — exactly what `partnerTransition`
 * allows from the partner's state. One form, so the reason box (needed by
 * suspend and terminate, `partnerActionNeedsReason`) goes with any press.
 */
export function PartnerControls({
  partner,
  csrfField,
}: {
  readonly partner: Partner;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(transitionPartnerAction);
  const actions = partnerActionsFor(partner.state);
  if (actions.length === 0) {
    return (
      <p className="text-sm text-foreground-muted">
        A terminated partner is a record: nothing is left to decide. A new partnership would be a
        new registration.
      </p>
    );
  }
  const needing = reasonNeededFor(actions);
  return (
    <form {...formProps} className="space-y-3" aria-label="Partner standing">
      {csrfField}
      <input type="hidden" name="partnerId" value={partner.id} />
      {needing.length > 0 ? (
        <TextareaField
          id={`standing-${partner.id}-reason`}
          name="reason"
          label="Reason"
          rows={2}
          maxLength={1000}
          hint={`Needed to ${needing
            .map((action) => PARTNER_ACTION_LABELS[action].label.toLowerCase())
            .join(' or ')}. The partner is told.`}
          error={fieldErrorOf(result, 'reason')}
        />
      ) : null}
      <ul className="space-y-2">
        {actions.map((action) => (
          <li key={action} className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              name="action"
              value={action}
              size="sm"
              variant={action === 'suspend' || action === 'terminate' ? 'secondary' : 'primary'}
              loading={pending}
            >
              {PARTNER_ACTION_LABELS[action].label}
            </Button>
            <span className="text-sm text-foreground-muted">
              {PARTNER_ACTION_LABELS[action].effect}
            </span>
          </li>
        ))}
      </ul>
      <FormMessage state={result} />
    </form>
  );
}

/** Draft a contract. Dates are typed in UTC; the rate is not here — it is a fee row. */
export function ContractForm({
  partner,
  defaultStartsAt,
  csrfField,
}: {
  readonly partner: Partner;
  /** A `datetime-local` value in UTC — the server's now. */
  readonly defaultStartsAt: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createContractAction);
  const id = `contract-${partner.id}`;
  return (
    <form {...formProps} className="space-y-4" aria-label="Draft a contract">
      {csrfField}
      <input type="hidden" name="partnerId" value={partner.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          id={`${id}-starts`}
          name="startsAt"
          label="Starts (UTC)"
          type="datetime-local"
          mono
          required
          defaultValue={defaultStartsAt}
          error={fieldErrorOf(result, 'startsAt')}
        />
        <Input
          id={`${id}-ends`}
          name="endsAt"
          label="Ends (UTC, optional)"
          type="datetime-local"
          mono
          hint="Empty: until ended by hand."
          error={fieldErrorOf(result, 'endsAt')}
        />
        <Input
          id={`${id}-window`}
          name="cookieWindowDays"
          label="Cookie window (days)"
          mono
          required
          inputMode="numeric"
          defaultValue="30"
          hint={`${AFFILIATE_COOKIE_WINDOW_MIN_DAYS} to ${AFFILIATE_COOKIE_WINDOW_MAX_DAYS}. Fixed on each click when it is followed.`}
          error={fieldErrorOf(result, 'cookieWindowDays')}
        />
        <Select
          id={`${id}-model`}
          name="attributionModel"
          label="Attribution"
          defaultValue="last_click"
          options={AFFILIATE_ATTRIBUTION_MODELS.map((model) => ({
            value: model,
            label: model === 'last_click' ? 'Last click' : model,
          }))}
          hint={selectError(
            fieldErrorOf(result, 'attributionModel'),
            'The last valid click covering the purchase decides.',
          )}
        />
      </div>
      <TextareaField
        id={`${id}-terms`}
        name="terms"
        label="Terms (optional)"
        rows={3}
        maxLength={4000}
        error={fieldErrorOf(result, 'terms')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Draft contract
        </Button>
        <span className="text-sm text-foreground-muted">
          A draft governs nothing until it is activated.
        </span>
      </div>
      <FormMessage state={result} />
    </form>
  );
}

/** Activate or end one contract — `partnerContractTransition` from its state. */
export function ContractControls({
  contract,
  csrfField,
}: {
  readonly contract: PartnerContract;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element | null {
  const [moved, move, moving] = useActionState<Result, FormData>(
    transitionContractAction,
    undefined,
  );
  const actions = contractActionsFor(contract.state);
  if (actions.length === 0) return null;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2">
        {actions.map((action) => (
          <form key={action} action={move}>
            {csrfField}
            <input type="hidden" name="partnerId" value={contract.partnerId} />
            <input type="hidden" name="contractId" value={contract.id} />
            <input type="hidden" name="action" value={action} />
            <Button
              type="submit"
              size="sm"
              variant={action === 'end' ? 'secondary' : 'primary'}
              loading={moving}
              aria-label={`${CONTRACT_ACTION_LABELS[action].label} the contract starting ${contract.startsAt.slice(0, 16).replace('T', ' ')} UTC`}
            >
              {CONTRACT_ACTION_LABELS[action].label}
            </Button>
          </form>
        ))}
      </div>
      <FormMessage state={moved} />
    </div>
  );
}

/** Make a link on the partner's behalf: a product or a listing, by its id. */
export function LinkForm({
  partner,
  csrfField,
}: {
  readonly partner: Partner;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createLinkAction);
  const id = `link-${partner.id}`;
  return (
    <form {...formProps} className="space-y-4" aria-label="Make a link">
      {csrfField}
      <input type="hidden" name="partnerId" value={partner.id} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          id={`${id}-kind`}
          name="targetKind"
          label="Links to"
          defaultValue="product"
          options={AFFILIATE_TARGET_KINDS.map((kind) => ({
            value: kind,
            label: kind === 'product' ? 'A product' : 'A listing (anything it sells)',
          }))}
          hint={selectError(fieldErrorOf(result, 'targetKind'), undefined)}
        />
        <Input
          id={`${id}-target`}
          name="targetId"
          label="Product or listing id"
          mono
          required
          hint="A public product or a published listing."
          error={fieldErrorOf(result, 'targetId')}
        />
        <Input
          id={`${id}-label`}
          name="label"
          label="Label (optional)"
          maxLength={80}
          error={fieldErrorOf(result, 'label')}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Make link
        </Button>
        <span className="text-sm text-foreground-muted">
          Refused when the affiliate program is off in the partner’s country, or the target is the
          partner’s own.
        </span>
      </div>
      <FormMessage state={result} />
    </form>
  );
}

/** Disable one live link. */
export function DisableLinkButton({
  link,
  csrfField,
}: {
  readonly link: AffiliateLink;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, act, acting] = useActionState<Result, FormData>(disableLinkAction, undefined);
  return (
    <form action={act} className="space-y-1">
      {csrfField}
      <input type="hidden" name="partnerId" value={link.partnerId} />
      <input type="hidden" name="linkId" value={link.id} />
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        loading={acting}
        aria-label={`Disable link ${link.code}`}
      >
        Disable
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/**
 * Retry a failed payout (TASK-106u). Drawn only where
 * `affiliatePayoutRetryable` holds; the API answers `not_retryable` otherwise.
 */
export function RetryPayoutButton({
  payoutId,
  csrfField,
}: {
  readonly payoutId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, act, acting] = useActionState<Result, FormData>(retryPayoutAction, undefined);
  return (
    <form action={act} className="space-y-2" aria-label="Retry this payout">
      {csrfField}
      <input type="hidden" name="payoutId" value={payoutId} />
      <p className="text-sm text-foreground-muted">
        The same ledger row and transfer key are used again, so a retry can never pay twice. Fix the
        cause first — a payout account, or the partner’s standing.
      </p>
      <Button type="submit" size="sm" loading={acting}>
        Retry the payout
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/**
 * Record an ordering provider's statement (TASK-106u; PRD §12 q1158). One
 * order per line; the boxes survive a refusal (P88e) so a long statement is
 * never typed twice.
 */
export function OrderingStatementForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const id = 'ordering-statement';
  const { result, pending, formProps } = useKeptForm(recordOrderingStatementAction);
  const lineProblems =
    result === undefined || result.ok
      ? []
      : result.fieldErrors.filter(
          (error) => error.path === 'lines' || error.path.startsWith('lines.'),
        );
  return (
    <form {...formProps} className="space-y-4" aria-label="Record a statement">
      {csrfField}
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          id={`${id}-provider`}
          name="provider"
          label="Provider"
          mono
          required
          maxLength={40}
          hint="The provider’s key, as its integration partner names it (e.g. ubereats)."
          error={fieldErrorOf(result, 'provider')}
        />
        <Input
          id={`${id}-reference`}
          name="reference"
          label="Statement reference"
          required
          maxLength={100}
          hint="The provider’s own id for the statement. A reference is recorded once."
          error={fieldErrorOf(result, 'reference')}
        />
        <Input
          id={`${id}-start`}
          name="periodStart"
          type="date"
          label="Period from"
          required
          error={fieldErrorOf(result, 'periodStart')}
        />
        <Input
          id={`${id}-end`}
          name="periodEnd"
          type="date"
          label="Period to"
          required
          error={fieldErrorOf(result, 'periodEnd')}
        />
      </div>
      <TextareaField
        id={`${id}-lines`}
        name="lines"
        label="Orders"
        rows={8}
        mono
        hint={`One order per line: ${STATEMENT_LINE_FORMAT}. The commission is in the line’s own currency, e.g. 12.50 | GBP.`}
      />
      {lineProblems.length === 0 ? null : (
        <ul
          role="alert"
          className="list-disc space-y-1 pl-5 text-sm text-danger"
          data-testid="statement-line-problems"
        >
          {lineProblems.map((problem) => (
            <li key={`${problem.path}-${problem.message}`}>
              {problem.path === 'lines' ? '' : `${problem.path}: `}
              {problem.message}
            </li>
          ))}
        </ul>
      )}
      <Button type="submit" loading={pending}>
        Record the statement
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
