'use client';

/**
 * Events ▸ Tournament Rulesets' and ▸ Tournaments' forms (TASK-244f · `TRN-2`,
 * `TRN-5`). The settings boxes are not written per sport: {@link SettingsFields}
 * draws one control per property of the sport's contracts schema
 * (`settingsFieldsFor`), and the action reads them back with the same table.
 * Forms whose refusal is expected dispatch from `onSubmit` (`useKeptForm`,
 * P88e) and keep their boxes; each box carries its refusal beside it.
 */

import { useActionState, useState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import {
  RULESET_SPORTS,
  type TournamentRulesetView,
  type TournamentSport,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  cancelTournamentAction,
  createRulesetAction,
  moveRulesetAction,
  updateRulesetAction,
  waiveFeeBillAction,
  type TournamentSaved,
} from '@/actions/tournaments.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  RULESET_MOVE_LABELS,
  RULESET_PRESETS,
  choiceLabel,
  orderedControlName,
  rulesetMovesFor,
  settingsBoxValue,
  settingsControlName,
  settingsFieldsFor,
  settingsHint,
  settingsLabel,
  type SettingsField,
} from '@/lib/tournament-consoles';

type Result = ActionResult<TournamentSaved> | undefined;

/** One control per property of the sport's schema, filled from `values`. */
export function SettingsFields({
  idPrefix,
  fields,
  values,
  result,
}: {
  readonly idPrefix: string;
  readonly fields: readonly SettingsField[];
  readonly values: Readonly<Record<string, unknown>>;
  readonly result: Result;
}): React.JSX.Element {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((field) => (
        <SettingsControl
          key={field.name}
          idPrefix={idPrefix}
          field={field}
          value={values[field.name]}
          error={fieldErrorOf(result, settingsControlName(field.name))}
        />
      ))}
    </div>
  );
}

function SettingsControl({
  idPrefix,
  field,
  value,
  error,
}: {
  readonly idPrefix: string;
  readonly field: SettingsField;
  readonly value: unknown;
  readonly error: string | undefined;
}): React.JSX.Element {
  const id = `${idPrefix}-${field.name}`;
  const name = settingsControlName(field.name);
  const label = settingsLabel(field.name);
  const hint = settingsHint(field);

  switch (field.kind) {
    case 'fixed':
      return (
        <div className="grid gap-1.5">
          <span className="type-caption text-foreground-muted">{label}</span>
          <span className="font-mono text-sm">{choiceLabel(field.value)}</span>
          <input type="hidden" name={name} value={String(field.value)} />
        </div>
      );
    case 'choice':
      return (
        <Select
          id={id}
          name={name}
          label={label}
          defaultValue={settingsBoxValue(value)}
          options={[
            ...(field.nullable ? [{ value: '', label: 'None' }] : []),
            ...field.options.map((option) => ({
              value: String(option),
              label: choiceLabel(option),
            })),
          ]}
          hint={selectError(error, hint)}
        />
      );
    case 'number':
      return (
        <Input
          id={id}
          name={name}
          label={label}
          mono
          inputMode="numeric"
          required={!field.nullable}
          defaultValue={settingsBoxValue(value)}
          hint={hint}
          error={error}
        />
      );
    case 'ordered':
      return (
        <OrderedControl
          id={id}
          field={field}
          value={value}
          label={label}
          hint={hint}
          error={error}
        />
      );
    case 'boolean':
      return (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name={name} defaultChecked={value === true} />
          {label}
          {error === undefined ? null : (
            <span role="alert" className="type-caption text-danger">
              {error}
            </span>
          )}
        </label>
      );
    case 'json':
      return (
        <TextareaField
          id={id}
          name={name}
          label={label}
          mono
          rows={3}
          defaultValue={settingsBoxValue(value)}
          {...(hint === undefined ? {} : { hint })}
          {...(error === undefined ? {} : { error })}
        />
      );
  }
}

/**
 * An ordered list of an enum's values (a tiebreak order, the formats offered):
 * one position per value, in order, each a choice or empty. Order is kept for
 * every list, because a schema cannot say which lists are ordered and keeping
 * order costs an unordered one nothing.
 */
function OrderedControl({
  id,
  field,
  value,
  label,
  hint,
  error,
}: {
  readonly id: string;
  readonly field: Extract<SettingsField, { kind: 'ordered' }>;
  readonly value: unknown;
  readonly label: string;
  readonly hint: string | undefined;
  readonly error: string | undefined;
}): React.JSX.Element {
  const stored = Array.isArray(value) ? value.map(String) : [];
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <fieldset
      className="grid gap-2 rounded-card border border-border p-3 sm:col-span-2"
      aria-describedby={error === undefined ? hintId : `${errorId} ${hintId}`}
    >
      <legend className="px-1 text-sm">{label}</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {field.options.map((_, position) => (
          <Select
            key={`${field.name}-${String(position)}`}
            id={`${id}-${position}`}
            name={orderedControlName(field.name, position)}
            label={`${label}, position ${position + 1}`}
            defaultValue={stored[position] ?? ''}
            options={[
              { value: '', label: '—' },
              ...field.options.map((option) => ({ value: option, label: choiceLabel(option) })),
            ]}
          />
        ))}
      </div>
      {hint === undefined ? null : (
        <span id={hintId} className="type-caption text-foreground-muted">
          {hint}
        </span>
      )}
      {error === undefined ? null : (
        <span id={errorId} role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </fieldset>
  );
}

/** A new draft: the sport, its key and name, and its settings starting from the sport's preset. */
export function NewRulesetForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createRulesetAction);
  const [sport, setSport] = useState<TournamentSport>(RULESET_SPORTS[0] ?? 'pickleball');
  const fields = settingsFieldsFor(sport);
  const preset = RULESET_PRESETS[sport] ?? {};

  return (
    <form {...formProps} className="space-y-4" aria-label="New ruleset">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          id="new-ruleset-sport"
          name="sport"
          label="Sport"
          value={sport}
          onChange={(next) => {
            const known = RULESET_SPORTS.find((candidate) => candidate === next);
            if (known !== undefined) setSport(known);
          }}
          options={RULESET_SPORTS.map((candidate) => ({
            value: candidate,
            label: choiceLabel(candidate),
          }))}
          hint={selectError(
            fieldErrorOf(result, 'sport'),
            'Only sports with a rules schema can have a ruleset.',
          )}
        />
        <Input
          id="new-ruleset-key"
          name="key"
          label="Key"
          mono
          required
          maxLength={64}
          hint="An existing key of this sport gets its next version; a new key starts at 1."
          error={fieldErrorOf(result, 'key')}
        />
        <Input
          id="new-ruleset-name"
          name="name"
          label="Name"
          required
          maxLength={120}
          error={fieldErrorOf(result, 'name')}
        />
      </div>
      <SettingsFields
        key={sport}
        idPrefix="new-ruleset"
        fields={fields}
        values={preset}
        result={result}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Create draft
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/** A draft's name and settings. A published or retired version is never drawn here. */
export function EditRulesetForm({
  ruleset,
  csrfField,
}: {
  readonly ruleset: TournamentRulesetView;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(updateRulesetAction);
  const fields = settingsFieldsFor(ruleset.sport);
  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={`Edit ${ruleset.key} v${ruleset.version}`}
    >
      {csrfField}
      <input type="hidden" name="rulesetId" value={ruleset.id} />
      <Input
        id={`ruleset-${ruleset.id}-name`}
        name="name"
        label="Name"
        required
        maxLength={120}
        defaultValue={ruleset.name}
        error={fieldErrorOf(result, 'name')}
      />
      <SettingsFields
        idPrefix={`ruleset-${ruleset.id}`}
        fields={fields}
        values={ruleset.settings}
        result={result}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Save draft
        </Button>
        <FormMessage state={result} success="Saved." />
      </div>
    </form>
  );
}

/** Publish, retire or a new version — exactly the moves the status allows. */
export function RulesetControls({
  ruleset,
  csrfField,
}: {
  readonly ruleset: TournamentRulesetView;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [moved, move, moving] = useActionState<Result, FormData>(moveRulesetAction, undefined);
  const moves = rulesetMovesFor(ruleset.status);
  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {moves.map((entry) => (
          <li key={entry}>
            <form action={move} className="flex flex-wrap items-center gap-3">
              {csrfField}
              <input type="hidden" name="rulesetId" value={ruleset.id} />
              <input type="hidden" name="move" value={entry} />
              <Button
                type="submit"
                size="sm"
                variant={entry === 'publish' ? 'primary' : 'secondary'}
                loading={moving}
              >
                {RULESET_MOVE_LABELS[entry].label}
              </Button>
              <span className="text-sm text-foreground-muted">
                {RULESET_MOVE_LABELS[entry].effect}
              </span>
            </form>
          </li>
        ))}
      </ul>
      <FormMessage state={moved} />
    </div>
  );
}

/** Waive a pending or failed fee bill; the reason is what the audit keeps. */
export function WaiveFeeBillForm({
  tournamentId,
  csrfField,
}: {
  readonly tournamentId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(waiveFeeBillAction);
  const reasonError = fieldErrorOf(result, 'reason');
  return (
    <form {...formProps} className="space-y-3" aria-label="Waive the fee bill">
      {csrfField}
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <TextareaField
        id={`waive-${tournamentId}-reason`}
        name="reason"
        label="Reason"
        rows={2}
        maxLength={500}
        hint="Kept in the audit trail with your name."
        {...(reasonError === undefined ? {} : { error: reasonError })}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          Waive the bill
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/** PRD §12 q1371: cancel somebody else's tournament, with a reason. */
export function CancelTournamentForm({
  tournamentId,
  csrfField,
}: {
  readonly tournamentId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(cancelTournamentAction);
  const reasonError = fieldErrorOf(result, 'reason');
  return (
    <form {...formProps} className="space-y-3" aria-label="Cancel the tournament">
      {csrfField}
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <TextareaField
        id={`cancel-${tournamentId}-reason`}
        name="reason"
        label="Why it is cancelled"
        rows={2}
        maxLength={500}
        hint="The players are told; the audit trail keeps it with your name. Every paid entry is refunded."
        {...(reasonError === undefined ? {} : { error: reasonError })}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant="danger" loading={pending}>
          Cancel the tournament
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}
