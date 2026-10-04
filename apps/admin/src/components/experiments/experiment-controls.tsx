'use client';

/**
 * An experiment's lifecycle buttons (TASK-105d · `FLAG-1`): exactly the
 * transitions `experimentTransition` allows from its state — the function
 * `ExperimentsService` asks under its row lock — each with what it does, and
 * delete for a draft only. Concluding may name a winner (the arms it had), or
 * none. A success redirects with its outcome, so only a refusal renders here.
 */

import { useActionState } from 'react';
import { Button, Select } from '@jeiger/ui';
import type { Experiment } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  deleteExperimentAction,
  transitionExperimentAction,
  type ExperimentSaved,
} from '@/actions/experiments.actions';
import { FormMessage } from '@/components/form-message';
import {
  EXPERIMENT_ACTION_LABELS,
  experimentActionsFor,
  experimentDeletable,
} from '@/lib/experiment-consoles';

type Result = ActionResult<ExperimentSaved> | undefined;

const NO_WINNER = '';

export function ExperimentControls({
  experiment,
  csrfField,
}: {
  readonly experiment: Experiment;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [moved, move, moving] = useActionState<Result, FormData>(
    transitionExperimentAction,
    undefined,
  );
  const [deleted, remove, deleting] = useActionState<Result, FormData>(
    deleteExperimentAction,
    undefined,
  );
  const actions = experimentActionsFor(experiment.state);

  if (actions.length === 0 && !experimentDeletable(experiment.state)) {
    return (
      <p className="text-sm text-foreground-muted">
        A concluded experiment is a record: nothing about it can change.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {actions.map((action) => (
          <li key={action}>
            <form action={move} className="flex flex-wrap items-end gap-3">
              {csrfField}
              <input type="hidden" name="key" value={experiment.key} />
              <input type="hidden" name="action" value={action} />
              {action === 'conclude' ? (
                <Select
                  id={`winner-${experiment.key}`}
                  name="winner"
                  label="Winner"
                  defaultValue={NO_WINNER}
                  containerClassName="min-w-40"
                  options={[
                    { value: NO_WINNER, label: 'none named' },
                    ...experiment.variants.map((variant) => ({
                      value: variant.key,
                      label: variant.key,
                    })),
                  ]}
                />
              ) : null}
              <Button
                type="submit"
                size="sm"
                variant={action === 'conclude' ? 'secondary' : 'primary'}
                loading={moving}
              >
                {EXPERIMENT_ACTION_LABELS[action].label}
              </Button>
              <span className="text-sm text-foreground-muted">
                {EXPERIMENT_ACTION_LABELS[action].effect}
              </span>
            </form>
          </li>
        ))}
      </ul>
      <FormMessage state={moved} />

      {experimentDeletable(experiment.state) ? (
        <form action={remove} className="flex flex-wrap items-center gap-3">
          {csrfField}
          <input type="hidden" name="key" value={experiment.key} />
          <Button type="submit" size="sm" variant="ghost" loading={deleting}>
            Delete draft
          </Button>
          <span className="text-sm text-foreground-muted">
            Only a draft can be deleted; one that ran is concluded instead.
          </span>
          <FormMessage state={deleted} />
        </form>
      ) : null}
    </div>
  );
}
