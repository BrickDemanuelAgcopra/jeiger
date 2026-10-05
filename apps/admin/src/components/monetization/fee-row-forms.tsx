'use client';

/**
 * Monetization ▸ Revenue Streams' fee-row forms (feature map §39's closing
 * rule: "every fee … is a row in a `fee_schedule` table keyed by stream ×
 * region × plan × partner × effective_date"; TASK-092e).
 *
 * The API has taken these writes since P13 and nothing in any console called
 * them, while `fee_schedule` ships **empty in production** (PRD §12 q33,
 * q789): every stream on this page reads "unpriced" until a row is written,
 * and before this form the only way to write one was `curl`. A row is never
 * edited — a price change is a newer row, and the one it replaces is
 * deactivated — so these are the only two verbs.
 *
 * `value` is the API's own unit, stated in the label rather than converted:
 * basis points for `pct`, minor units for `fixed`. A form that took "2.5%" and
 * multiplied would be a second place for the unit to be wrong.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { FEE_STREAMS, FEE_TYPES } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { createFeeRowAction, deactivateFeeRowAction } from '@/actions/monetization.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';

const TEXTAREA =
  'w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none';

export function CreateFeeRowForm({
  csrfField,
  defaultEffectiveDate,
}: {
  readonly csrfField: React.ReactNode;
  /** A `datetime-local` value in UTC — the server's now. */
  readonly defaultEffectiveDate: string;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createFeeRowAction);
  const tiersError = fieldErrorOf(result, 'tiers');
  return (
    <form {...formProps} className="space-y-3" data-testid="fee-row-create">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          name="stream"
          label="Stream"
          options={FEE_STREAMS.map((value) => ({ value, label: value }))}
          hint={selectError(fieldErrorOf(result, 'stream'), undefined)}
        />
        <Select
          name="feeType"
          label="Fee type"
          defaultValue="pct"
          options={FEE_TYPES.map((value) => ({ value, label: value }))}
          hint={selectError(
            fieldErrorOf(result, 'feeType'),
            'pct: basis points of the amount. fixed: minor units. tiered: the ladder below.',
          )}
        />
        <Input
          name="value"
          label="Value (bps or minor units)"
          type="number"
          min={0}
          mono
          hint="250 is 2.5% on a pct row; 30 is 0.30 on a fixed row. Empty on a tiered row."
          error={fieldErrorOf(result, 'value')}
        />
        <Input
          name="currency"
          label="Currency"
          mono
          required
          maxLength={3}
          hint="ISO-4217. A fixed fee, a floor and a ceiling are in it."
          error={fieldErrorOf(result, 'currency')}
        />
        <Input
          name="region"
          label="Region"
          mono
          maxLength={2}
          hint="ISO-3166-1 alpha-2. Empty: global."
          error={fieldErrorOf(result, 'region')}
        />
        <Input
          name="planId"
          label="Plan id"
          mono
          hint="Optional. A plan-keyed row outranks a region one."
          error={fieldErrorOf(result, 'planId')}
        />
        <Input
          name="partnerId"
          label="Partner id"
          mono
          hint="Optional. A Certified Partner Program’s id (referral_commission, certified_membership) or an affiliate partner’s id (affiliate_commission); a partner-keyed row outranks every other."
          error={fieldErrorOf(result, 'partnerId')}
        />
        <Input
          name="effectiveDate"
          label="Effective from (UTC)"
          type="datetime-local"
          mono
          required
          defaultValue={defaultEffectiveDate}
          error={fieldErrorOf(result, 'effectiveDate')}
        />
        <Input
          name="min"
          label="Floor (minor units)"
          type="number"
          min={0}
          mono
          error={fieldErrorOf(result, 'min')}
        />
        <Input
          name="max"
          label="Ceiling (minor units)"
          type="number"
          min={0}
          mono
          error={fieldErrorOf(result, 'max')}
        />
        <Input
          name="note"
          label="Note"
          maxLength={500}
          containerClassName="sm:col-span-2"
          hint="Free text somebody can find the row by."
          error={fieldErrorOf(result, 'note')}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="fee-row-tiers" className="text-sm font-medium">
          Tiers (tiered rows only)
        </label>
        <textarea
          id="fee-row-tiers"
          name="tiers"
          rows={3}
          aria-describedby="fee-row-tiers-hint fee-row-tiers-error"
          className={TEXTAREA}
        />
        <p id="fee-row-tiers-hint" className="text-xs text-foreground-muted">
          JSON, ascending: {'[{"upTo":5000,"bps":500},{"upTo":null,"bps":300}]'}. Only the last rung
          may be unbounded.
        </p>
        {tiersError === undefined ? null : (
          <p id="fee-row-tiers-error" className="text-sm text-danger">
            {tiersError}
          </p>
        )}
      </div>
      <Button type="submit" loading={pending}>
        Write fee row
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function DeactivateFeeRowForm({
  csrfField,
  feeRowId,
  stream,
}: {
  readonly csrfField: React.ReactNode;
  readonly feeRowId: string;
  readonly stream: string;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    deactivateFeeRowAction,
    undefined,
  );
  return (
    <form action={action}>
      {csrfField}
      <input type="hidden" name="feeRowId" value={feeRowId} />
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        loading={pending}
        aria-label={`Deactivate ${stream} row ${feeRowId.slice(0, 8)}`}
      >
        Deactivate
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
