'use client';

/**
 * The SDK licences section's controls (TASK-107k · `MON-4`).
 *
 * Every form is dispatched from `onSubmit` inside a transition (P88e): a
 * refused mint keeps the name and ranges somebody typed, where a
 * `<form action>` would reset them. Refusals are worded from
 * `sdk.refusals.*` by code (`sdkRefusalKey`), and a code without wording
 * keeps the API's own sentence.
 *
 * Minting draws the secret **from the action's own result**, once
 * (`SecretOnce`, P81b): the API keeps only a hash, and the page's key list,
 * refreshed under the form, never has it.
 */

import { useActionState, useId, useRef, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select, formatMoney } from '@jeiger/ui';
import type { SdkInvoice, SdkInvoicePayment } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  declareSdkRevShare,
  mintSdkKey,
  paySdkInvoice,
  revokeSdkKey,
  takeOverSdkBills,
  type SdkSecretShown,
} from '@/actions/sdk.actions';
import { StripeConfirm } from '@/components/ads/stripe-confirm';
import { SecretOnce } from '@/components/developer/secret-once';
import { DECLARATION_FIELDS as D, KEY_FIELDS as K, sdkRefusalKey } from '@/lib/sdk-view';

const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function useSubmit<T>(
  action: (previous: ActionResult<T> | undefined, form: FormData) => Promise<ActionResult<T>>,
): {
  readonly state: ActionResult<T> | undefined;
  readonly pending: boolean;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
} {
  const [state, dispatch] = useActionState<ActionResult<T> | undefined, FormData>(action, IDLE);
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

function errorAt(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

export function SdkRefusal({
  state,
  testId,
}: {
  readonly state: ActionResult<unknown> | undefined;
  readonly testId: string;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (state === undefined || state.ok) return null;
  const key = sdkRefusalKey(state.code);
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId} data-code={state.code}>
      {key !== undefined && t.has(key) ? t(key) : state.message}
    </p>
  );
}

function Hidden({
  businessId,
  licenceId,
}: {
  readonly businessId: string;
  readonly licenceId: string;
}): React.JSX.Element {
  return (
    <>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="licenceId" value={licenceId} />
    </>
  );
}

/** Mint a `jsk_` key: a name, and the address ranges it may be used from (all, when empty). */
export function MintKeyForm({
  businessId,
  licenceId,
  csrfField,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('sdk.keys');
  const ids = useId();
  const { state, pending, onSubmit } = useSubmit<SdkSecretShown>(mintSdkKey);
  const cidrsError = errorAt(state, K.allowedCidrs);
  return (
    <div className="flex flex-col gap-4">
      {state?.ok === true ? (
        <SecretOnce subject={state.data.name} secret={state.data.secret} testId="sdk-key-secret" />
      ) : null}
      <form
        onSubmit={onSubmit}
        className="flex flex-col gap-4"
        aria-label={t('mint')}
        data-testid="sdk-key-mint"
        noValidate
      >
        {csrfField}
        <Hidden businessId={businessId} licenceId={licenceId} />
        <Input
          name={K.name}
          label={t('name')}
          maxLength={80}
          required
          error={errorAt(state, K.name)}
          data-testid="sdk-key-mint-name"
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-cidrs`} className="text-sm font-medium">
            {t('cidrs')}
          </label>
          <textarea
            id={`${ids}-cidrs`}
            name={K.allowedCidrs}
            rows={3}
            aria-describedby={`${ids}-cidrs-hint`}
            aria-invalid={cidrsError === undefined ? undefined : true}
            className={TEXTAREA}
            data-testid="sdk-key-mint-cidrs"
          />
          <p
            id={`${ids}-cidrs-hint`}
            className={
              cidrsError === undefined ? 'text-xs text-foreground-muted' : 'text-xs text-danger'
            }
            data-testid="sdk-key-mint-cidrs-hint"
          >
            {cidrsError ?? t('cidrsHint')}
          </p>
        </div>
        <SdkRefusal state={state} testId="sdk-key-mint-refusal" />
        <div>
          <Button type="submit" loading={pending} data-testid="sdk-key-mint-submit">
            {t('mint')}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Revoke a live key. Never undone: a lost or leaked key is replaced by minting another. */
export function RevokeKeyForm({
  businessId,
  licenceId,
  keyId,
  keyName,
  csrfField,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  readonly keyId: string;
  readonly keyName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('sdk.keys');
  const ids = useId();
  const { state, pending, onSubmit } = useSubmit<never>(revokeSdkKey);
  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-1"
      aria-label={t('revokeLabel', { name: keyName })}
    >
      {csrfField}
      <Hidden businessId={businessId} licenceId={licenceId} />
      <input type="hidden" name="keyId" value={keyId} />
      <div className="flex items-center gap-2 text-xs">
        <input
          id={`${ids}-confirm`}
          type="checkbox"
          required
          data-testid={`sdk-key-revoke-confirm-${keyId}`}
        />
        <label htmlFor={`${ids}-confirm`}>{t('revokeConfirm')}</label>
      </div>
      <div>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          data-testid={`sdk-key-revoke-${keyId}`}
        >
          {t('revoke')}
        </Button>
      </div>
      <SdkRefusal state={state} testId={`sdk-key-revoke-refusal-${keyId}`} />
    </form>
  );
}

/**
 * Declare the gross the engines made in an ended month — the rev-share
 * statement. Declared once and never amended (q1195), so it asks to be
 * ticked first.
 */
export function DeclarationForm({
  businessId,
  licenceId,
  months,
  csrfField,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  /** The months {@link declarableMonths} offers, with their words. */
  readonly months: readonly { readonly value: string; readonly label: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('sdk.declare');
  const ids = useId();
  const { state, pending, onSubmit } = useSubmit<never>(declareSdkRevShare);
  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-4"
      aria-label={t('label')}
      data-testid="sdk-declare"
      noValidate
    >
      {csrfField}
      <Hidden businessId={businessId} licenceId={licenceId} />
      <div className="flex flex-col gap-1">
        <Select
          name={D.month}
          label={t('month')}
          options={months.map((month) => ({ value: month.value, label: month.label }))}
          defaultValue={months[0]?.value ?? ''}
          data-testid="sdk-declare-month"
        />
        {errorAt(state, D.month) === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {errorAt(state, D.month)}
          </p>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name={D.gross}
          label={t('gross')}
          hint={t('grossHint')}
          inputMode="decimal"
          required
          error={errorAt(state, D.gross)}
          data-testid="sdk-declare-gross"
        />
        <Input
          name={D.currency}
          label={t('currency')}
          hint={t('currencyHint')}
          maxLength={3}
          required
          error={errorAt(state, D.currency)}
          data-testid="sdk-declare-currency"
        />
      </div>
      <div className="flex items-center gap-2 text-sm">
        <input id={`${ids}-confirm`} type="checkbox" required data-testid="sdk-declare-confirm" />
        <label htmlFor={`${ids}-confirm`}>{t('confirm')}</label>
      </div>
      <SdkRefusal state={state} testId="sdk-declare-refusal" />
      <div>
        <Button type="submit" loading={pending} data-testid="sdk-declare-submit">
          {t('submit')}
        </Button>
      </div>
    </form>
  );
}

/**
 * Pay a failed bill by hand — the way out of `past_due` (TASK-107d's
 * `payByHand`, the data licence invoice's shape). The key is minted when the
 * person presses Pay and reused on a retry of the same bill (P56).
 */
export function SdkInvoicePay({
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
  readonly invoice: Pick<SdkInvoice, 'id' | 'amountMinor' | 'currency'>;
  readonly csrfField: React.ReactNode;
  readonly publishableKey: string | undefined;
  readonly donePath: string;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('sdk.bills');
  const key = useRef<string | null>(null);
  const [state, dispatch] = useActionState<ActionResult<SdkInvoicePayment> | undefined, FormData>(
    paySdkInvoice,
    IDLE,
  );
  const [pending, startPaying] = useTransition();
  const total = formatMoney(invoice.amountMinor, invoice.currency ?? 'GBP', locale);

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
      <Hidden businessId={businessId} licenceId={licenceId} />
      <input type="hidden" name="invoiceId" value={invoice.id} />
      <div>
        <Button
          type="submit"
          size="sm"
          loading={pending}
          disabled={publishableKey === undefined}
          data-testid={`sdk-invoice-pay-${invoice.id}`}
        >
          {t('payTotal', { total })}
        </Button>
      </div>
      {publishableKey === undefined ? (
        <p
          className="text-sm text-foreground-muted"
          data-testid={`sdk-invoice-no-stripe-${invoice.id}`}
        >
          {t('noStripe')}
        </p>
      ) : null}
      <SdkRefusal state={state} testId={`sdk-invoice-pay-refusal-${invoice.id}`} />
    </form>
  );
}

/** Become the payer: the licence's next bills are charged to this member's saved card. */
export function TakeOverForm({
  businessId,
  licenceId,
  csrfField,
}: {
  readonly businessId: string;
  readonly licenceId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('sdk.bills');
  const { state, pending, onSubmit } = useSubmit<never>(takeOverSdkBills);
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2" aria-label={t('takeOver')}>
      {csrfField}
      <Hidden businessId={businessId} licenceId={licenceId} />
      <p className="text-sm text-foreground-muted">{t('takeOverHint')}</p>
      <div>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          data-testid="sdk-take-over"
        >
          {t('takeOver')}
        </Button>
      </div>
      <SdkRefusal state={state} testId="sdk-take-over-refusal" />
    </form>
  );
}
