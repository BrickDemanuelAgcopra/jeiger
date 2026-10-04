'use client';

/**
 * The experiment editor (TASK-105d · `FLAG-1`): a new draft, or an edit of
 * one that has not concluded. Every box is what `ExperimentInputSchema` /
 * `ExperimentUpdateSchema` read, and the share boxes are the **surface's own
 * variants** (control first), so a variant the surface's code does not know
 * cannot be typed at all; changing the surface of a new draft redraws them.
 *
 * Once an experiment has started its arms and goal are fixed — the service
 * refuses any change to them (`frozen`) — so they are drawn read-only and sent
 * back unchanged in hidden fields, which is what the `PUT` needs.
 *
 * Dispatched from `onSubmit` (P88e): a refusal keeps the boxes as typed.
 */

import { useState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { EXPERIMENT_SURFACES, type Experiment, type ExperimentSurface } from '@jeiger/contracts';

import { createExperimentAction, updateExperimentAction } from '@/actions/experiments.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  WEIGHT_FIELD_PREFIX,
  defaultSharePercent,
  editableFieldsFor,
  surfaceGoals,
  surfaceVariants,
  weightPercentOf,
} from '@/lib/experiment-consoles';

const NO_GOAL = '';

export function ExperimentForm({
  experiment,
  csrfField,
}: {
  /** Absent for a new draft. */
  readonly experiment?: Experiment;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const creating = experiment === undefined;
  const { result, pending, formProps } = useKeptForm(
    creating ? createExperimentAction : updateExperimentAction,
  );
  const [surface, setSurface] = useState<ExperimentSurface>(
    experiment?.surface ?? EXPERIMENT_SURFACES[0].key,
  );
  const armsEditable = creating || editableFieldsFor(experiment.state).arms;
  const id = creating ? 'new-experiment' : `experiment-${experiment.key}`;
  const variants = surfaceVariants(surface);
  const goals = surfaceGoals(surface);
  const goal = experiment?.goal ?? goals[0] ?? NO_GOAL;
  const variantsError = fieldErrorOf(result, 'variants');

  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={creating ? 'New experiment' : `Edit ${experiment.key}`}
    >
      {csrfField}
      {creating ? null : <input type="hidden" name="key" value={experiment.key} />}

      <div className="grid gap-3 sm:grid-cols-2">
        {creating ? (
          <>
            <Input
              id={`${id}-key`}
              name="key"
              label="Key"
              mono
              required
              maxLength={63}
              hint="This run's own name, e.g. liked_you_layout_2026_10. Lower-case letters, digits and underscores."
              error={fieldErrorOf(result, 'key')}
            />
            <Select
              id={`${id}-surface`}
              name="surface"
              label="Surface"
              value={surface}
              onChange={(value) => {
                const next = EXPERIMENT_SURFACES.find((definition) => definition.key === value);
                if (next !== undefined) setSurface(next.key);
              }}
              options={EXPERIMENT_SURFACES.map((definition) => ({
                value: definition.key,
                label: `${definition.key} (inside the ${definition.flag} flag)`,
              }))}
              hint={selectError(
                fieldErrorOf(result, 'surface'),
                'Where the arms are drawn. A surface is code: only these exist.',
              )}
            />
          </>
        ) : null}
        <Input
          id={`${id}-name`}
          name="name"
          label="Name"
          required
          maxLength={200}
          defaultValue={experiment?.name}
          error={fieldErrorOf(result, 'name')}
        />
        <Input
          id={`${id}-traffic`}
          name="trafficPct"
          label="Traffic (%)"
          type="number"
          min={0}
          max={100}
          step={1}
          mono
          required
          defaultValue={experiment?.trafficPct ?? 100}
          hint="The share of the flag's audience that is in the experiment at all. Raising it keeps everyone already in, in the same arm."
          error={fieldErrorOf(result, 'trafficPct')}
        />
      </div>

      <TextareaField
        id={`${id}-description`}
        name="description"
        label="Description"
        rows={2}
        maxLength={2000}
        defaultValue={experiment?.description ?? undefined}
        error={fieldErrorOf(result, 'description')}
      />

      <fieldset
        className="grid gap-3 sm:grid-cols-3"
        aria-describedby={variantsError === undefined ? undefined : `${id}-variants-error`}
      >
        <legend className="type-caption mb-1 text-foreground-muted">
          {armsEditable
            ? 'Arms — each one’s share in %; the shares add up to 100. The first is the status quo and the control.'
            : 'Arms — fixed since the experiment started.'}
        </legend>
        {variants.map((variant, index) =>
          armsEditable ? (
            <Input
              key={`${surface}:${variant}`}
              id={`${id}-weight-${variant}`}
              name={`${WEIGHT_FIELD_PREFIX}${variant}`}
              label={index === 0 ? `${variant} (control)` : variant}
              type="number"
              min={0}
              max={100}
              step="0.01"
              mono
              defaultValue={
                experiment === undefined
                  ? defaultSharePercent(variants.length, index)
                  : weightPercentOf(experiment.variants, variant)
              }
            />
          ) : (
            <p key={variant} className="text-sm">
              <span className="font-mono">{variant}</span>{' '}
              {weightPercentOf(experiment?.variants ?? [], variant) ?? '—'}%
              {weightPercentOf(experiment?.variants ?? [], variant) === undefined ? null : (
                <input
                  type="hidden"
                  name={`${WEIGHT_FIELD_PREFIX}${variant}`}
                  value={weightPercentOf(experiment?.variants ?? [], variant)}
                />
              )}
            </p>
          ),
        )}
        {variantsError === undefined ? null : (
          <p id={`${id}-variants-error`} role="alert" className="text-sm text-danger sm:col-span-3">
            {variantsError}
          </p>
        )}
      </fieldset>

      {armsEditable ? (
        <Select
          key={surface}
          id={`${id}-goal`}
          name="goal"
          label="Goal"
          defaultValue={goal}
          options={[
            ...goals.map((value) => ({ value, label: value })),
            { value: NO_GOAL, label: 'none — count exposures only' },
          ]}
          hint={selectError(
            fieldErrorOf(result, 'goal'),
            'A person converts when this happens to them after their first exposure.',
          )}
        />
      ) : (
        <p className="text-sm">
          Goal: <span className="font-mono">{experiment?.goal ?? 'none'}</span> (fixed since it
          started)
          <input type="hidden" name="goal" value={experiment?.goal ?? NO_GOAL} />
        </p>
      )}

      <TextareaField
        id={`${id}-audience`}
        name="audience"
        label="Audience (targeting JSON)"
        rows={3}
        mono
        defaultValue={
          experiment === undefined || Object.keys(experiment.audience).length === 0
            ? ''
            : JSON.stringify(experiment.audience)
        }
        hint='Who inside the flag’s audience may be included, in the flags’ own vocabulary — e.g. {"countries":["US"]}. A listed cohort means only those people. Empty: everyone the flag admits.'
        error={fieldErrorOf(result, 'audience')}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending}>
          {creating ? 'Create draft' : 'Save changes'}
        </Button>
        <FormMessage state={result} success="Saved." />
      </div>
    </form>
  );
}
