'use client';

/**
 * The Data licensing section's controls (TASK-106r · `MON-3`).
 *
 * Every form is dispatched from `onSubmit` inside a transition (P88e): a
 * refused request keeps the purpose somebody typed, where a `<form action>`
 * would reset it. Refusals are worded from `dataLicensing.refusals.*` by code
 * (`dataLicensingRefusalKey`), and a code without wording keeps the API's own
 * sentence. Success redirects, so the only answer drawn here is a refusal.
 */

import { useActionState, useId, useRef, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Select, formatMoney } from '@jeiger/ui';
import type { DataLicenceInvoice, DataLicenceInvoicePayment } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  askForDataRelease,
  moveDataLicence,
  payDataLicenceInvoice,
  requestDataLicence,
  takeOverDataLicenceBill,
} from '@/actions/data-licensing.actions';
import { StripeConfirm } from '@/components/ads/stripe-confirm';
import {
  DELIVERY_CHOICES,
  REQUEST_FIELDS as F,
  dataLicensingRefusalKey,
} from '@/lib/data-licensing-view';

type State = ActionResult<never> | undefined;

const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function useSubmit(action: (previous: State, form: FormData) => Promise<ActionResult<never>>): {
  readonly state: State;
  readonly pending: boolean;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
} {
  const [state, dispatch] = useActionState<State, FormData>(action, IDLE);
  const [pending, start] = useTransition();
  return {
    state,
    pending,
    onSubmit: (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      start(() => dispatch(data));
    },
  };
}

function errorAt(state: State, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

export function DataLicensingRefusal({
  state,
  testId,
}: {
  readonly state: ActionResult<unknown> | undefined;
  readonly testId: string;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (state === undefined || state.ok) return null;
  const key = dataLicensingRefusalKey(state.code);
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId} data-code={state.code}>
      {key !== undefined && t.has(key) ? t(key) : state.message}
    </p>
  );
}

/** Ask for a licence: what the data is for, and how it should arrive. */
export function LicenceRequestForm({
  businessId,
  datasetId,
  csrfField,
}: {
  readonly businessId: string;
  readonly datasetId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('dataLicensing.request');
  const ids = useId();
  const { state, pending, onSubmit } = useSubmit(requestDataLicence);
  const purposeError = errorAt(state, F.purpose);
  const deliveryError = errorAt(state, F.delivery);
  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-4"
      aria-label={t('label')}
      data-testid="licence-request-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name={F.datasetId} value={datasetId} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-purpose`} className="text-sm font-medium">
          {t('purpose')}
        </label>
        <textarea
          id={`${ids}-purpose`}
          name={F.purpose}
          rows={4}
          maxLength={2000}
          aria-describedby={`${ids}-purpose-hint`}
          aria-invalid={purposeError === undefined ? undefined : true}
          className={TEXTAREA}
          data-testid="licence-request-purpose"
        />
        <p
          id={`${ids}-purpose-hint`}
          className={
            purposeError === undefined ? 'text-xs text-foreground-muted' : 'text-xs text-danger'
          }
          data-testid="licence-request-purpose-hint"
        >
          {purposeError ?? t('purposeHint')}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Select
          name={F.delivery}
          label={t('delivery')}
          hint={t('deliveryHint')}
          options={DELIVERY_CHOICES.map((value) => ({ value, label: t(`choices.${value}`) }))}
          defaultValue="export"
          data-testid="licence-request-delivery"
        />
        {deliveryError === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {deliveryError}
          </p>
        )}
      </div>
      <div>
        <Button type="submit" loading={pending} data-testid="licence-request-submit">
          {t('submit')}
        </Button>
      </div>
      <DataLicensingRefusal state={state} testId="licence-request-refusal" />
    </form>
  );
}

/**
 * Accept or Withdraw. Neither is undone — an accepted licence's terms are
 * frozen and a withdrawn one is closed for good — so each asks to be ticked
 * first.
 */
export function LicenceMoveForm({
  businessId,
  licenceId,
  move,
  csrfField,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  readonly move: 'accept' | 'withdraw';
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('dataLicensing.moves');
  const ids = useId();
  const { state, pending, onSubmit } = useSubmit(moveDataLicence);
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2" aria-label={t(`${move}.label`)}>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="licenceId" value={licenceId} />
      <input type="hidden" name="move" value={move} />
      <p className="text-sm text-foreground-muted">{t(`${move}.hint`)}</p>
      <div className="flex items-center gap-2 text-sm">
        <input
          id={`${ids}-confirm`}
          type="checkbox"
          required
          data-testid={`licence-${move}-confirm`}
        />
        <label htmlFor={`${ids}-confirm`}>{t(`${move}.confirm`)}</label>
      </div>
      <div>
        <Button
          type="submit"
          size="sm"
          variant={move === 'accept' ? 'primary' : 'secondary'}
          loading={pending}
          data-testid={`licence-${move}`}
        >
          {t(`${move}.submit`)}
        </Button>
      </div>
      <DataLicensingRefusal state={state} testId={`licence-${move}-refusal`} />
    </form>
  );
}

/** Ask for this period's release. Asking twice in a period answers the same release. */
export function ReleaseAskForm({
  businessId,
  licenceId,
  csrfField,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('dataLicensing.releases');
  const { state, pending, onSubmit } = useSubmit(askForDataRelease);
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2" aria-label={t('ask')}>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="licenceId" value={licenceId} />
      <div>
        <Button type="submit" size="sm" loading={pending} data-testid="release-ask">
          {t('ask')}
        </Button>
      </div>
      <DataLicensingRefusal state={state} testId="release-ask-refusal" />
    </form>
  );
}

/**
 * Pay a failed invoice by hand — the way out of `past_due` (TASK-106t; P106j's
 * `DataLicenceInvoicesService.payByHand`, the P106b `StatementPay` shape). The
 * key is minted when the person presses Pay and reused on a retry of the same
 * invoice (P56).
 */
export function InvoicePay({
  businessId,
  licenceId,
  invoice,
  csrfField,
  publishableKey,
  donePath,
  locale,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  readonly invoice: Pick<DataLicenceInvoice, 'id' | 'amountMinor' | 'currency'>;
  readonly csrfField: React.ReactNode;
  readonly publishableKey: string | undefined;
  readonly donePath: string;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('dataLicensing.invoices');
  const key = useRef<string | null>(null);
  const [state, dispatch] = useActionState<
    ActionResult<DataLicenceInvoicePayment> | undefined,
    FormData
  >(payDataLicenceInvoice, IDLE);
  const [pending, startPaying] = useTransition();
  const total = formatMoney(invoice.amountMinor, invoice.currency, locale);

  if (state?.ok === true && state.data.clientSecret !== null && publishableKey !== undefined) {
    return (
      <StripeConfirm
        publishableKey={publishableKey}
        clientSecret={state.data.clientSecret}
        label={t('payTotal', { total })}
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
      aria-label={t('payTotal', { total })}
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="licenceId" value={licenceId} />
      <input type="hidden" name="invoiceId" value={invoice.id} />
      <div>
        <Button
          type="submit"
          size="sm"
          loading={pending}
          disabled={publishableKey === undefined}
          data-testid={`invoice-pay-${invoice.id}`}
        >
          {t('payTotal', { total })}
        </Button>
      </div>
      {publishableKey === undefined ? (
        <p
          className="text-sm text-foreground-muted"
          data-testid={`invoice-no-stripe-${invoice.id}`}
        >
          {t('noStripe')}
        </p>
      ) : null}
      <DataLicensingRefusal state={state} testId={`invoice-pay-refusal-${invoice.id}`} />
    </form>
  );
}

/** Take the bill over: the licence's next invoices are charged to this member's saved card. */
export function TakeOverForm({
  businessId,
  licenceId,
  csrfField,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('dataLicensing.invoices');
  const { state, pending, onSubmit } = useSubmit(takeOverDataLicenceBill);
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2" aria-label={t('takeOver')}>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="licenceId" value={licenceId} />
      <p className="text-sm text-foreground-muted">{t('takeOverHint')}</p>
      <div>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          data-testid="licence-take-over"
        >
          {t('takeOver')}
        </Button>
      </div>
      <DataLicensingRefusal state={state} testId="licence-take-over-refusal" />
    </form>
  );
}
