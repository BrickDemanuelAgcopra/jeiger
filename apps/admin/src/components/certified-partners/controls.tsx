'use client';

/**
 * The Certified Partner Program's buttons (TASK-106f · `MON-3`). Each is drawn
 * from the contracts' tables (`lib/certified-partner-consoles.ts`), so a press
 * the service would refuse is not offered; the service still judges it under
 * its row lock, and its refusal is shown here. A success redirects with its
 * outcome, so only a refusal renders in place.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';
import type { Certification, CertifiedProgram, ReferralJob } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  decideCertificationAction,
  recordAuditAction,
  resolveDisputeAction,
  transitionProgramAction,
  type ProgramSaved,
} from '@/actions/certified-partners.actions';
import { FormMessage } from '@/components/form-message';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  CERTIFICATION_DECISION_LABELS,
  PROGRAM_ACTION_LABELS,
  decisionNeedsReason,
  decisionsToDraw,
  programActionsFor,
} from '@/lib/certified-partner-consoles';

type Result = ActionResult<ProgramSaved> | undefined;

/** Open or close — exactly what `certifiedProgramTransition` allows from the program's state. */
export function ProgramControls({
  program,
  csrfField,
}: {
  readonly program: CertifiedProgram;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [moved, move, moving] = useActionState<Result, FormData>(
    transitionProgramAction,
    undefined,
  );
  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {programActionsFor(program.state).map((action) => (
          <li key={action}>
            <form action={move} className="flex flex-wrap items-center gap-3">
              {csrfField}
              <input type="hidden" name="programId" value={program.id} />
              <input type="hidden" name="action" value={action} />
              <Button
                type="submit"
                size="sm"
                variant={action === 'close' ? 'secondary' : 'primary'}
                loading={moving}
              >
                {PROGRAM_ACTION_LABELS[action].label}
              </Button>
              <span className="text-sm text-foreground-muted">
                {PROGRAM_ACTION_LABELS[action].effect}
              </span>
            </form>
          </li>
        ))}
      </ul>
      <FormMessage state={moved} />
    </div>
  );
}

/**
 * The administrator's decisions on one application. Reject, suspend and
 * revoke need a reason (read from the write schema), so the reason box sits in
 * the one form all buttons submit; certify is missing until the latest audit
 * passed, and a sentence says so.
 */
export function DecisionControls({
  certification,
  csrfField,
}: {
  readonly certification: Certification;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(decideCertificationAction);
  const { decisions, certifyWaits } = decisionsToDraw(certification);
  const id = `decide-${certification.id}`;

  if (decisions.length === 0 && !certifyWaits) {
    return (
      <p className="text-sm text-foreground-muted">
        A {certification.state} application is a record: no decision is left to make. A new
        application would be a new row.
      </p>
    );
  }

  return (
    <form {...formProps} className="space-y-3" aria-label="Decision">
      {csrfField}
      <input type="hidden" name="certificationId" value={certification.id} />
      {decisions.some((action) => decisionNeedsReason(action)) ? (
        <TextareaField
          id={`${id}-reason`}
          name="reason"
          label="Reason"
          rows={2}
          maxLength={1000}
          hint={`Needed to ${decisions
            .filter((action) => decisionNeedsReason(action))
            .map((action) => CERTIFICATION_DECISION_LABELS[action].label.toLowerCase())
            .join(', ')}. The business reads it.`}
          error={fieldErrorOf(result, 'reason')}
        />
      ) : null}
      <ul className="space-y-2">
        {decisions.map((action) => (
          <li key={action} className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              name="action"
              value={action}
              size="sm"
              variant={['reject', 'suspend', 'revoke'].includes(action) ? 'secondary' : 'primary'}
              loading={pending}
            >
              {CERTIFICATION_DECISION_LABELS[action].label}
            </Button>
            <span className="text-sm text-foreground-muted">
              {CERTIFICATION_DECISION_LABELS[action].effect}
            </span>
          </li>
        ))}
      </ul>
      {certifyWaits ? (
        <p className="text-sm text-warning">
          Certify appears once the latest audit has passed every criterion.
        </p>
      ) : null}
      <FormMessage state={result} />
    </form>
  );
}

/**
 * One audit: passed or failed for **every** criterion of the program, each
 * with an optional note, and a note for the visit. Append-only — the form
 * says so, because a mistake is corrected by recording another audit.
 */
export function AuditForm({
  certification,
  program,
  csrfField,
}: {
  readonly certification: Certification;
  readonly program: CertifiedProgram;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(recordAuditAction);
  const id = `audit-${certification.id}`;
  return (
    <form {...formProps} className="space-y-4" aria-label="Record an audit">
      {csrfField}
      <input type="hidden" name="certificationId" value={certification.id} />
      {program.criteria.map((criterion) => {
        const error = fieldErrorOf(result, `result.${criterion.key}`);
        return (
          <fieldset
            key={criterion.key}
            className="grid gap-2 rounded-card border border-border p-3"
            aria-describedby={error === undefined ? undefined : `${id}-${criterion.key}-error`}
          >
            <legend className="px-1 text-sm">
              <span className="font-mono">{criterion.key}</span> — {criterion.label}
            </legend>
            <input type="hidden" name="criterionKey" value={criterion.key} />
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-1.5">
                <input type="radio" name={`result.${criterion.key}`} value="pass" />
                Passed
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" name={`result.${criterion.key}`} value="fail" />
                Failed
              </label>
            </div>
            {error === undefined ? null : (
              <span
                id={`${id}-${criterion.key}-error`}
                role="alert"
                className="type-caption text-danger"
              >
                {error}
              </span>
            )}
            <Input
              id={`${id}-${criterion.key}-note`}
              name={`note.${criterion.key}`}
              label={`Note on ${criterion.key}`}
              maxLength={1000}
            />
          </fieldset>
        );
      })}
      <TextareaField
        id={`${id}-note`}
        name="note"
        label="Note on the visit"
        rows={2}
        maxLength={2000}
        error={fieldErrorOf(result, 'note')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Record audit
        </Button>
        <span className="text-sm text-foreground-muted">
          An audit is never edited; a mistake is corrected by recording another.
        </span>
      </div>
      <FormMessage state={result} />
    </form>
  );
}

/**
 * The answer to a disputed commission (`permission.finance.manage`). Upheld
 * names the value the job should be charged on, in the job's currency (0
 * waives it) — the commission moves to what the fixed terms make of it and the
 * difference is a new entry; rejected keeps the commission.
 */
export function ResolutionForm({
  job,
  csrfField,
}: {
  readonly job: ReferralJob;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(resolveDisputeAction);
  const id = `resolve-${job.id}`;
  const currency = job.currency ?? '';
  return (
    <form {...formProps} className="space-y-3" aria-label="Answer the dispute">
      {csrfField}
      <input type="hidden" name="jobId" value={job.id} />
      <input type="hidden" name="currency" value={currency} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          id={`${id}-value`}
          name="value"
          label={`Corrected value (${currency})`}
          mono
          inputMode="decimal"
          hint="Only for Uphold: what the job should be charged on. 0 waives the commission."
          error={fieldErrorOf(result, 'valueMinor')}
        />
      </div>
      <TextareaField
        id={`${id}-note`}
        name="note"
        label="Note"
        rows={2}
        maxLength={1000}
        hint="Required. The business reads it."
        error={fieldErrorOf(result, 'note')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" name="outcome" value="upheld" size="sm" loading={pending}>
          Uphold
        </Button>
        <Button
          type="submit"
          name="outcome"
          value="rejected"
          size="sm"
          variant="secondary"
          loading={pending}
        >
          Reject dispute
        </Button>
      </div>
      <FormMessage state={result} />
    </form>
  );
}
