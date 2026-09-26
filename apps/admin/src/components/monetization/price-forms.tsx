'use client';

/**
 * Monetization ▸ Dynamic Pricing's forms — schedule a price, end or withdraw
 * one, create a price test and move it on (feature map §39 "price books per
 * country/currency/platform, price tests (A/B), promo & intro offers …
 * price-change scheduling"; TASK-092e over TASK-092c's routes; ADR-123).
 *
 * Each reads its body with the contracts schema the API applies
 * (`lib/monetization-consoles.ts`), so a refusal names a field either way. The
 * two create forms keep what was typed on a refusal (`useKeptForm`, P88e): a
 * price refused for starting in the past, or a test whose shares do not add
 * up, is corrected rather than retyped.
 *
 * Labels do not contain one another ("List price", "Intro offer price"),
 * because `getByLabel` and a screen reader both match a substring (P83d).
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { PRICE_PLATFORMS, type PriceTest } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createPriceTestAction,
  endPriceAction,
  schedulePriceAction,
  setPriceTestStatusAction,
  withdrawPriceAction,
} from '@/actions/monetization.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import { PRICE_TEST_MOVE_LABELS, priceTestMoves } from '@/lib/monetization-consoles';

const TEXTAREA =
  'w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none';

export function SchedulePriceForm({
  csrfField,
  planId,
  tests,
}: {
  readonly csrfField: React.ReactNode;
  readonly planId: string;
  /** This plan's tests that may still take a price (draft or running). */
  readonly tests: readonly Pick<PriceTest, 'id' | 'key' | 'status'>[];
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(schedulePriceAction);
  return (
    <form {...formProps} className="space-y-3" data-testid="price-schedule">
      {csrfField}
      <input type="hidden" name="planId" value={planId} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Input
          name="country"
          label="Country"
          mono
          maxLength={2}
          hint="ISO-3166-1 alpha-2. Empty: every country."
          error={fieldErrorOf(result, 'country')}
        />
        <Select
          name="platform"
          label="Platform"
          defaultValue=""
          options={[
            { value: '', label: 'every platform' },
            ...PRICE_PLATFORMS.map((value) => ({ value, label: value })),
          ]}
          hint={selectError(
            fieldErrorOf(result, 'platform'),
            'A store price that differs from the web on purpose is a row, not a mismatch.',
          )}
        />
        <Input
          name="currency"
          label="Currency"
          mono
          required
          maxLength={3}
          hint="ISO-4217."
          error={fieldErrorOf(result, 'currency')}
        />
        <Input
          name="amount"
          label="List price (minor units)"
          type="number"
          min={0}
          mono
          required
          hint="Integer. 999 is 9.99."
          error={fieldErrorOf(result, 'amount')}
        />
        <Input
          name="introAmount"
          label="Intro offer price (minor units)"
          type="number"
          min={0}
          mono
          hint="Optional. Charged as a repeating discount on the list price."
          error={fieldErrorOf(result, 'intro') ?? fieldErrorOf(result, 'intro.amount')}
        />
        <Input
          name="introPeriods"
          label="Intro offer periods"
          type="number"
          min={1}
          max={24}
          mono
          hint="Billing periods at the intro price. Not on a weekly or lifetime plan."
          error={fieldErrorOf(result, 'intro.periods')}
        />
        <Input
          name="effectiveFrom"
          label="Starts (UTC)"
          type="datetime-local"
          mono
          hint="Empty: now. Never in the past — history is not rewritten."
          error={fieldErrorOf(result, 'effectiveFrom')}
        />
        <Input
          name="effectiveUntil"
          label="Ends (UTC)"
          type="datetime-local"
          mono
          hint="Empty: until ended or replaced."
          error={fieldErrorOf(result, 'effectiveUntil')}
        />
        <Select
          name="priceTestId"
          label="Price test"
          defaultValue=""
          options={[
            { value: '', label: 'none — the book price' },
            ...tests.map((test) => ({ value: test.id, label: `${test.key} (${test.status})` })),
          ]}
          hint={selectError(
            fieldErrorOf(result, 'priceTestId'),
            "A variant's price is a row naming its test.",
          )}
        />
        <Input
          name="variant"
          label="Variant"
          mono
          hint="The variant key this row prices. With a test only."
          error={fieldErrorOf(result, 'variant')}
        />
      </div>
      <Button type="submit" loading={pending}>
        Schedule price
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function EndPriceForm({
  csrfField,
  planId,
  priceId,
  defaultUntil,
}: {
  readonly csrfField: React.ReactNode;
  readonly planId: string;
  readonly priceId: string;
  /** A `datetime-local` value in UTC — the server's now. */
  readonly defaultUntil: string;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(endPriceAction);
  return (
    <form {...formProps} className="flex flex-wrap items-end gap-2">
      {csrfField}
      <input type="hidden" name="planId" value={planId} />
      <input type="hidden" name="priceId" value={priceId} />
      <Input
        name="effectiveUntil"
        label="End at (UTC)"
        type="datetime-local"
        mono
        required
        defaultValue={defaultUntil}
        error={fieldErrorOf(result, 'effectiveUntil')}
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        End price
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function WithdrawPriceForm({
  csrfField,
  planId,
  priceId,
}: {
  readonly csrfField: React.ReactNode;
  readonly planId: string;
  readonly priceId: string;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    withdrawPriceAction,
    undefined,
  );
  return (
    <form action={action}>
      {csrfField}
      <input type="hidden" name="planId" value={planId} />
      <input type="hidden" name="priceId" value={priceId} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Withdraw
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function CreatePriceTestForm({
  csrfField,
  planId,
}: {
  readonly csrfField: React.ReactNode;
  readonly planId: string;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createPriceTestAction);
  const variantsError = fieldErrorOf(result, 'variants');
  return (
    <form {...formProps} className="space-y-3" data-testid="price-test-create">
      {csrfField}
      <input type="hidden" name="planId" value={planId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="key"
          label="Test key"
          mono
          required
          hint="lower_snake_case, unique across every test."
          error={fieldErrorOf(result, 'key')}
        />
        <Input name="name" label="Test name" required error={fieldErrorOf(result, 'name')} />
      </div>
      <div className="space-y-1">
        <label htmlFor="price-test-variants" className="text-sm font-medium">
          Variants
        </label>
        <textarea
          id="price-test-variants"
          name="variants"
          rows={3}
          required
          defaultValue={'control = 5000\nvariant_a = 5000'}
          aria-describedby="price-test-variants-hint price-test-variants-error"
          className={TEXTAREA}
        />
        <p id="price-test-variants-hint" className="text-xs text-foreground-muted">
          One per line: a key, then its share of buyers in basis points. A `control` variant is
          priced by the book; the shares add up to 10 000.
        </p>
        {variantsError === undefined ? null : (
          <p id="price-test-variants-error" className="text-sm text-danger">
            {variantsError}
          </p>
        )}
      </div>
      <Button type="submit" loading={pending}>
        Create test
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function PriceTestStatusForms({
  csrfField,
  planId,
  test,
}: {
  readonly csrfField: React.ReactNode;
  readonly planId: string;
  readonly test: Pick<PriceTest, 'id' | 'key' | 'status'>;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    setPriceTestStatusAction,
    undefined,
  );
  const moves = priceTestMoves(test.status);
  if (moves.length === 0) return <span className="text-foreground-subtle">ended</span>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {moves.map((to) => (
        <form key={to} action={action}>
          {csrfField}
          <input type="hidden" name="planId" value={planId} />
          <input type="hidden" name="testId" value={test.id} />
          <input type="hidden" name="status" value={to} />
          <Button
            type="submit"
            size="sm"
            variant={to === 'ended' ? 'secondary' : 'primary'}
            loading={pending}
            aria-label={`${PRICE_TEST_MOVE_LABELS[to]} test ${test.key}`}
          >
            {PRICE_TEST_MOVE_LABELS[to]}
          </Button>
        </form>
      ))}
      <FormMessage state={result} />
    </div>
  );
}
