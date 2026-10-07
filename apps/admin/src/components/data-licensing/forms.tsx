'use client';

/**
 * Data Licensing's forms and buttons (TASK-106m · `MON-3`). Each control is
 * drawn from the contracts' tables (`lib/data-licensing-consoles.ts`), so a
 * press the service would refuse is not offered; the service still judges it
 * under its row lock, and its refusal is shown here. Forms whose refusal is
 * expected dispatch from `onSubmit` (`useKeptForm`, P88e) and keep their boxes.
 */

import { useActionState, useState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import {
  DATA_FEED_CADENCES,
  DATA_LICENSING_K_CEILING,
  DATA_LICENSING_K_FLOOR,
  type AdminDataLicence,
  type AdminDataset,
  type DatasetSource,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createDatasetAction,
  endLicenceAction,
  offerLicenceAction,
  transitionDatasetAction,
  updateDatasetAction,
  type DataLicensingSaved,
} from '@/actions/data-licensing.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  DATASET_ACTION_LABELS,
  LICENCE_MOVE_LABELS,
  datasetActionsFor,
  sourceColumns,
  type AdminLicenceMove,
} from '@/lib/data-licensing-consoles';

type Result = ActionResult<DataLicensingSaved> | undefined;

/**
 * A new dataset, or a draft's rewrite. The source is chosen first; its
 * columns are then ticked by role, so a column the source lacks cannot be
 * picked. A saved column the source no longer offers is drawn ticked and
 * kept (the service then refuses it as `source_unavailable`), never dropped.
 */
export function DatasetForm({
  dataset,
  sources,
  csrfField,
}: {
  /** Absent for a new draft. */
  readonly dataset?: AdminDataset;
  readonly sources: readonly DatasetSource[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const creating = dataset === undefined;
  const { result, pending, formProps } = useKeptForm(
    creating ? createDatasetAction : updateDatasetAction,
  );
  const [sourceKey, setSourceKey] = useState(dataset?.source ?? sources[0]?.key ?? '');
  const source = sources.find((candidate) => candidate.key === sourceKey);
  const offered = source === undefined ? { dimensions: [], measures: [] } : sourceColumns(source);
  const keep = (offeredNames: readonly string[], saved: readonly string[] | undefined) => [
    ...offeredNames,
    ...(dataset?.source === sourceKey
      ? (saved ?? []).filter((n) => !offeredNames.includes(n))
      : []),
  ];
  const dimensions = keep(offered.dimensions, dataset?.dimensions);
  const measures = keep(offered.measures, dataset?.measures);
  const id = creating ? 'new-dataset' : `dataset-${dataset.id}`;

  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={creating ? 'New dataset' : `Edit ${dataset.title}`}
    >
      {csrfField}
      {creating ? null : <input type="hidden" name="datasetId" value={dataset.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          id={`${id}-key`}
          name="key"
          label="Key"
          mono
          required
          maxLength={64}
          defaultValue={dataset?.key}
          hint="What businesses and releases call it, e.g. review-ratings."
          error={fieldErrorOf(result, 'key')}
        />
        <Input
          id={`${id}-title`}
          name="title"
          label="Title"
          required
          maxLength={120}
          defaultValue={dataset?.title}
          error={fieldErrorOf(result, 'title')}
        />
        <Select
          id={`${id}-source`}
          name="source"
          label="Source"
          value={sourceKey}
          onChange={setSourceKey}
          options={sources.map((candidate) => ({
            value: candidate.key,
            label: `${candidate.title} (${candidate.key})`,
          }))}
          hint={selectError(
            fieldErrorOf(result, 'source'),
            source === undefined
              ? 'This source is not registered in the API process.'
              : `One person is ${source.subject}.`,
          )}
        />
        <Input
          id={`${id}-k`}
          name="k"
          label="k (fewest people per cell)"
          mono
          required
          inputMode="numeric"
          defaultValue={String(dataset?.k ?? 10)}
          hint={`${DATA_LICENSING_K_FLOOR} to ${DATA_LICENSING_K_CEILING}. A release uses this or data_licensing.k_min, whichever is higher.`}
          error={fieldErrorOf(result, 'k')}
        />
      </div>
      <TextareaField
        id={`${id}-description`}
        name="description"
        label="Description"
        rows={2}
        maxLength={2000}
        defaultValue={dataset?.description}
        hint="What a business reads in the catalogue."
        error={fieldErrorOf(result, 'description')}
      />
      <ColumnBoxes
        key={`d-${sourceKey}`}
        legend="Dimensions — what a cell is grouped by"
        name="dimensions"
        names={dimensions}
        checked={dataset?.source === sourceKey ? dataset.dimensions : []}
        error={fieldErrorOf(result, 'dimensions')}
      />
      <ColumnBoxes
        key={`m-${sourceKey}`}
        legend="Measures — what a cell sums"
        name="measures"
        names={measures}
        checked={dataset?.source === sourceKey ? dataset.measures : []}
        error={fieldErrorOf(result, 'measures')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          {creating ? 'Create draft' : 'Save draft'}
        </Button>
        <FormMessage state={result} success={creating ? undefined : 'Saved.'} />
      </div>
    </form>
  );
}

function ColumnBoxes({
  legend,
  name,
  names,
  checked,
  error,
}: {
  readonly legend: string;
  readonly name: string;
  readonly names: readonly string[];
  readonly checked: readonly string[];
  readonly error: string | undefined;
}): React.JSX.Element {
  const errorId = `${name}-error`;
  return (
    <fieldset
      className="grid gap-2 rounded-card border border-border p-3"
      aria-describedby={error === undefined ? undefined : errorId}
    >
      <legend className="px-1 text-sm">{legend}</legend>
      {names.length === 0 ? (
        <p className="text-sm text-foreground-muted">The source offers none.</p>
      ) : (
        <div className="flex flex-wrap gap-4 text-sm">
          {names.map((column) => (
            <label key={column} className="flex items-center gap-1.5 font-mono">
              <input
                type="checkbox"
                name={name}
                value={column}
                defaultChecked={checked.includes(column)}
              />
              {column}
            </label>
          ))}
        </div>
      )}
      {error === undefined ? null : (
        <span id={errorId} role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </fieldset>
  );
}

/** Publish or retire — exactly what `datasetTransition` allows from the status. */
export function DatasetControls({
  dataset,
  csrfField,
}: {
  readonly dataset: AdminDataset;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [moved, move, moving] = useActionState<Result, FormData>(
    transitionDatasetAction,
    undefined,
  );
  const actions = datasetActionsFor(dataset.status);
  if (actions.length === 0) {
    return (
      <p className="text-sm text-foreground-muted">
        A retired dataset takes no request or offer; licences already active keep receiving
        releases.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {actions.map((action) => (
          <li key={action}>
            <form action={move} className="flex flex-wrap items-center gap-3">
              {csrfField}
              <input type="hidden" name="datasetId" value={dataset.id} />
              <input type="hidden" name="action" value={action} />
              <Button
                type="submit"
                size="sm"
                variant={action === 'retire' ? 'secondary' : 'primary'}
                loading={moving}
              >
                {DATASET_ACTION_LABELS[action].label}
              </Button>
              <span className="text-sm text-foreground-muted">
                {DATASET_ACTION_LABELS[action].effect}
              </span>
            </form>
          </li>
        ))}
      </ul>
      <FormMessage state={moved} />
    </div>
  );
}

/** The terms offered on a request: delivery, dates (UTC), price in its currency, permitted use. */
export function OfferForm({
  licence,
  defaultStartsAt,
  defaultEndsAt,
  csrfField,
}: {
  readonly licence: AdminDataLicence;
  /** `datetime-local` values in UTC. */
  readonly defaultStartsAt: string;
  readonly defaultEndsAt: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(offerLicenceAction);
  const [delivery, setDelivery] = useState<string>(licence.delivery);
  const id = `offer-${licence.id}`;
  return (
    <form {...formProps} className="space-y-4" aria-label="Offer terms">
      {csrfField}
      <input type="hidden" name="licenceId" value={licence.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          id={`${id}-delivery`}
          name="delivery"
          label="Delivery"
          value={delivery}
          onChange={setDelivery}
          options={[
            { value: 'export', label: 'One export' },
            { value: 'feed', label: 'A feed (a release each period)' },
          ]}
          hint={selectError(
            fieldErrorOf(result, 'delivery'),
            `The business asked for ${licence.delivery === 'feed' ? `a ${licence.cadence ?? ''} feed` : 'an export'}.`,
          )}
        />
        {delivery === 'feed' ? (
          <Select
            id={`${id}-cadence`}
            name="cadence"
            label="Cadence"
            defaultValue={licence.cadence ?? 'monthly'}
            options={DATA_FEED_CADENCES.map((cadence) => ({ value: cadence, label: cadence }))}
            hint={selectError(fieldErrorOf(result, 'cadence'), undefined)}
          />
        ) : null}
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
          label="Ends (UTC)"
          type="datetime-local"
          mono
          required
          defaultValue={defaultEndsAt}
          hint="At most three years after the start."
          error={fieldErrorOf(result, 'endsAt')}
        />
        <Input
          id={`${id}-currency`}
          name="currency"
          label="Currency"
          mono
          required
          maxLength={3}
          defaultValue={licence.currency ?? ''}
          error={fieldErrorOf(result, 'currency')}
        />
        <Input
          id={`${id}-price`}
          name="price"
          label="Price"
          mono
          required
          inputMode="decimal"
          hint="In the currency’s own units, e.g. 1200.00. An export pays it once; a feed pays it for each week or month it runs."
          error={fieldErrorOf(result, 'priceMinor')}
        />
      </div>
      <TextareaField
        id={`${id}-terms`}
        name="terms"
        label="Terms — the permitted use"
        rows={4}
        maxLength={10_000}
        defaultValue={licence.terms ?? undefined}
        error={fieldErrorOf(result, 'terms')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          {LICENCE_MOVE_LABELS.offer.label}
        </Button>
        <span className="text-sm text-foreground-muted">{LICENCE_MOVE_LABELS.offer.effect}</span>
      </div>
      <FormMessage state={result} />
    </form>
  );
}

/** Decline or terminate, with the note the business reads (`DataLicenceDecisionSchema`). */
export function EndLicenceForm({
  licence,
  moves,
  csrfField,
}: {
  readonly licence: AdminDataLicence;
  readonly moves: readonly Exclude<AdminLicenceMove, 'offer'>[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(endLicenceAction);
  return (
    <form {...formProps} className="space-y-3" aria-label="End the licence">
      {csrfField}
      <input type="hidden" name="licenceId" value={licence.id} />
      <TextareaField
        id={`end-${licence.id}-note`}
        name="note"
        label="Note"
        rows={2}
        maxLength={2000}
        hint="Required. The business reads it."
        error={fieldErrorOf(result, 'note')}
      />
      <ul className="space-y-2">
        {moves.map((move) => (
          <li key={move} className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              name="move"
              value={move}
              size="sm"
              variant="secondary"
              loading={pending}
            >
              {LICENCE_MOVE_LABELS[move].label}
            </Button>
            <span className="text-sm text-foreground-muted">
              {LICENCE_MOVE_LABELS[move].effect}
            </span>
          </li>
        ))}
      </ul>
      <FormMessage state={result} />
    </form>
  );
}
