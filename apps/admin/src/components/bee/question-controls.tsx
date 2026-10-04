'use client';

/**
 * A question's lifecycle buttons (TASK-105d · `DATE-7`): exactly what
 * `beeQuestionTransition` allows from its state — publish a draft, retire a
 * live question — and delete for a draft only. A success redirects with its
 * outcome, so only a refusal renders here.
 */

import { useActionState } from 'react';
import { Button } from '@jeiger/ui';
import type { BeeQuestion } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  deleteBeeQuestionAction,
  transitionBeeQuestionAction,
  type BeeSaved,
} from '@/actions/bee.actions';
import { FormMessage } from '@/components/form-message';
import {
  BEE_QUESTION_ACTION_LABELS,
  beeQuestionActionsFor,
  beeQuestionDeletable,
} from '@/lib/bee-consoles';

type Result = ActionResult<BeeSaved> | undefined;

export function BeeQuestionControls({
  question,
  csrfField,
}: {
  readonly question: Pick<BeeQuestion, 'key' | 'state'>;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [moved, move, moving] = useActionState<Result, FormData>(
    transitionBeeQuestionAction,
    undefined,
  );
  const [deleted, remove, deleting] = useActionState<Result, FormData>(
    deleteBeeQuestionAction,
    undefined,
  );
  const actions = beeQuestionActionsFor(question.state);

  if (actions.length === 0 && !beeQuestionDeletable(question.state)) {
    return (
      <p className="text-sm text-foreground-muted">
        A retired question is read-only. Its answers stay with the people who gave them.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {actions.map((action) => (
        <form key={action} action={move} className="flex flex-wrap items-center gap-3">
          {csrfField}
          <input type="hidden" name="key" value={question.key} />
          <input type="hidden" name="action" value={action} />
          <Button
            type="submit"
            size="sm"
            variant={action === 'publish' ? 'primary' : 'secondary'}
            loading={moving}
          >
            {BEE_QUESTION_ACTION_LABELS[action].label}
          </Button>
          <span className="text-sm text-foreground-muted">
            {BEE_QUESTION_ACTION_LABELS[action].effect}
          </span>
        </form>
      ))}
      <FormMessage state={moved} />
      {beeQuestionDeletable(question.state) ? (
        <form action={remove} className="flex flex-wrap items-center gap-3">
          {csrfField}
          <input type="hidden" name="key" value={question.key} />
          <Button type="submit" size="sm" variant="ghost" loading={deleting}>
            Delete draft
          </Button>
          <FormMessage state={deleted} />
        </form>
      ) : null}
    </div>
  );
}
