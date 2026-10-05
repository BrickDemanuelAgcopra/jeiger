'use client';

/**
 * The Certified Partner section's controls (TASK-106g · `MON-3`).
 *
 * Every form is dispatched from `onSubmit` inside a transition (P88e): a
 * refused value or dispute keeps the words somebody typed, where a `<form
 * action>` would reset them. Refusals are worded from `certified.refusals.*`
 * by code (`certifiedRefusalKey`), and a code without wording keeps the API's
 * own sentence.
 */

import { useActionState, useId, useRef, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import type { PartnerStatement, PartnerStatementPayment, ReferralJob } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  applyForCertification,
  disputeJob,
  payPartnerStatement,
  reportJobValue,
  withdrawCertification,
} from '@/actions/certified.actions';
import { StripeConfirm } from '@/components/ads/stripe-confirm';
import { FieldAlert, TEXTAREA } from '@/components/quotes/quotes-parts';
import {
  DISPUTE_FIELDS,
  VALUE_FIELDS,
  certifiedRefusalKey,
  valueControlOf,
} from '@/lib/certified-view';
import { fromMinor } from '@/lib/quotes-form';

type State<T> = ActionResult<T> | undefined;

export function CertifiedRefusal({
  state,
  testId,
}: {
  readonly state: State<unknown>;
  readonly testId: string;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (state === undefined || state.ok) return null;
  const key = certifiedRefusalKey(state.code);
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId} data-code={state.code}>
      {key !== undefined && t.has(key) ? t(key) : state.message}
    </p>
  );
}

/** The first message for a control, whichever path it came under. */
function errorAt(state: State<unknown>, control: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => valueControlOf(error.path) === control)?.message;
}

function useSubmit<T>(action: (previous: State<T>, form: FormData) => Promise<ActionResult<T>>): {
  readonly state: State<T>;
  readonly dispatch: (form: FormData) => void;
  readonly pending: boolean;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
} {
  const [state, dispatch] = useActionState<State<T>, FormData>(action, IDLE);
  const [pending, start] = useTransition();
  return {
    state,
    dispatch,
    pending,
    onSubmit: (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      start(() => dispatch(data));
    },
  };
}

/* -------------------------------------------------------------- programs */

export function ApplyButton({
  businessId,
  programId,
  programName,
  csrfField,
}: {
  readonly businessId: string;
  readonly programId: string;
  readonly programName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('certified');
  const { state, dispatch, pending, onSubmit } = useSubmit(applyForCertification);
  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      className="flex flex-col gap-1"
      aria-label={t('programs.applyTo', { program: programName })}
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="programId" value={programId} />
      <div>
        <Button type="submit" size="sm" loading={pending} data-testid={`apply-${programId}`}>
          {t('programs.apply')}
        </Button>
      </div>
      <CertifiedRefusal state={state} testId={`apply-refusal-${programId}`} />
    </form>
  );
}

/**
 * Leaving is not undone by pressing again — a withdrawn place is terminal and
 * applying again is a new application — so the button asks to be ticked first.
 */
export function WithdrawForm({
  businessId,
  certificationId,
  certified,
  csrfField,
}: {
  readonly businessId: string;
  readonly certificationId: string;
  /** A member leaves; an applicant withdraws. */
  readonly certified: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('certified');
  const ids = useId();
  const { state, dispatch, pending, onSubmit } = useSubmit(withdrawCertification);
  return (
    <form action={dispatch} onSubmit={onSubmit} className="flex flex-col gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="certificationId" value={certificationId} />
      <div className="flex items-center gap-2 text-sm">
        <input
          id={`${ids}-confirm`}
          type="checkbox"
          required
          data-testid={`withdraw-confirm-${certificationId}`}
        />
        <label htmlFor={`${ids}-confirm`}>
          {certified ? t('memberships.leaveConfirm') : t('memberships.withdrawConfirm')}
        </label>
      </div>
      <div>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          data-testid={`withdraw-${certificationId}`}
        >
          {certified ? t('memberships.leave') : t('memberships.withdraw')}
        </Button>
      </div>
      <CertifiedRefusal state={state} testId={`withdraw-refusal-${certificationId}`} />
    </form>
  );
}

/* ------------------------------------------------------------------ jobs */

/**
 * Report or revise a job's value. Once a first report fixed the currency,
 * the box is drawn read-only — the action reads the value in the job's own
 * currency whatever the form sends.
 */
export function ValueForm({
  businessId,
  job,
  csrfField,
}: {
  readonly businessId: string;
  readonly job: Pick<ReferralJob, 'id' | 'valueMinor' | 'currency'>;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('certified');
  const { state, dispatch, pending, onSubmit } = useSubmit(reportJobValue);
  const first = job.currency === null;
  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      className="flex flex-col gap-4"
      data-testid="value-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="jobId" value={job.id} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name={VALUE_FIELDS.value}
          label={t('job.value')}
          hint={t('job.valueHint')}
          inputMode="decimal"
          defaultValue={fromMinor(job.valueMinor, job.currency)}
          error={errorAt(state, VALUE_FIELDS.value)}
          mono
          data-testid="value-amount"
        />
        <Input
          name={VALUE_FIELDS.currency}
          label={t('job.currency')}
          hint={first ? t('job.currencyHint') : t('job.currencyFixed')}
          defaultValue={job.currency ?? ''}
          readOnly={!first}
          maxLength={3}
          autoCapitalize="characters"
          error={errorAt(state, VALUE_FIELDS.currency)}
          mono
          data-testid="value-currency"
        />
      </div>
      <CertifiedRefusal state={state} testId="value-refusal" />
      <div>
        <Button type="submit" loading={pending} data-testid="value-submit">
          {first ? t('job.report') : t('job.revise')}
        </Button>
      </div>
    </form>
  );
}

export function DisputeForm({
  businessId,
  jobId,
  csrfField,
}: {
  readonly businessId: string;
  readonly jobId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('certified');
  const ids = useId();
  const { state, dispatch, pending, onSubmit } = useSubmit(disputeJob);
  const error = errorAt(state, DISPUTE_FIELDS.reason);
  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      className="flex flex-col gap-3"
      data-testid="dispute-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="jobId" value={jobId} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-reason`} className="text-sm font-medium">
          {t('job.disputeReason')}
        </label>
        <textarea
          id={`${ids}-reason`}
          name={DISPUTE_FIELDS.reason}
          rows={3}
          maxLength={1000}
          aria-invalid={error === undefined ? undefined : true}
          className={TEXTAREA}
          data-testid="dispute-reason"
        />
        <FieldAlert message={error} />
      </div>
      <CertifiedRefusal state={state} testId="dispute-refusal" />
      <div>
        <Button type="submit" variant="secondary" loading={pending} data-testid="dispute-submit">
          {t('job.dispute')}
        </Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------ statements */

/**
 * Pay a failed statement by hand — the way out of `past_due` (P106b;
 * `PartnerStatementsService.payByHand`). The key is minted when the person
 * presses Pay and reused on a retry of the same statement (P56).
 */
export function StatementPay({
  businessId,
  statement,
  csrfField,
  publishableKey,
  donePath,
  locale,
}: {
  readonly businessId: string;
  readonly statement: Pick<PartnerStatement, 'id' | 'amountMinor' | 'currency'>;
  readonly csrfField: React.ReactNode;
  readonly publishableKey: string | undefined;
  readonly donePath: string;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('certified');
  const key = useRef<string | null>(null);
  const [state, dispatch] = useActionState<State<PartnerStatementPayment>, FormData>(
    payPartnerStatement,
    IDLE,
  );
  const [pending, startPaying] = useTransition();
  const total = formatMoney(statement.amountMinor, statement.currency, locale);

  if (state?.ok === true && state.data.clientSecret !== null && publishableKey !== undefined) {
    return (
      <StripeConfirm
        publishableKey={publishableKey}
        clientSecret={state.data.clientSecret}
        label={t('statements.payTotal', { total })}
        donePath={donePath}
      />
    );
  }

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        key.current ??= crypto.randomUUID();
        data.set('idempotencyKey', key.current);
        startPaying(() => dispatch(data));
      }}
      className="flex flex-col gap-1"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="statementId" value={statement.id} />
      <div>
        <Button
          type="submit"
          size="sm"
          loading={pending}
          disabled={publishableKey === undefined}
          data-testid={`statement-pay-${statement.id}`}
        >
          {t('statements.payTotal', { total })}
        </Button>
      </div>
      {publishableKey === undefined ? (
        <p className="text-sm text-foreground-muted">{t('statements.noStripe')}</p>
      ) : null}
      <CertifiedRefusal state={state} testId={`statement-refusal-${statement.id}`} />
    </form>
  );
}
