'use client';

/**
 * One topic: rename, disable, or fold it into another (`TAX-2`).
 *
 * ## Merge is the operation this screen exists for
 *
 * A topic taxonomy accumulates near-duplicates — "Live music", "Live Music",
 * "live-music" — and the fix is not a rename: three rows with assignments
 * pointing at them have to become one row with all of the assignments.
 * `POST /admin/topics/:id/merge` does that in a transaction and reports how
 * many moved, which this shows rather than swallowing. A merge that reassigned
 * zero is almost always the wrong pair, and an operator who saw only "merged"
 * would never find out.
 *
 * The path parameter is the topic that stops existing independently, so the
 * control lives on the *source* row and names the target. That direction is
 * easy to get backwards, which is why the button says "fold this into" rather
 * than "merge".
 *
 * ## A merged topic is shown, greyed, not hidden
 *
 * `mergedIntoId` is set and the row stays. Hiding it would make an accidental
 * merge invisible and unfindable; showing it is what lets somebody see where a
 * name went.
 */

import { useActionState } from 'react';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import type { Topic } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  mergeTopicAction,
  updateTopicAction,
  type TopicMergeResultView,
  type TopicWriteResult,
} from '@/actions/taxonomy.actions';
import { FormMessage } from '@/components/form-message';

export function TopicRow({
  topic,
  mergeTargets,
  canEdit,
  csrfField,
}: {
  readonly topic: Topic;
  /** Every other active topic, for the merge picker. */
  readonly mergeTargets: readonly Topic[];
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [saveState, saveAction, savePending] = useActionState<
    ActionResult<TopicWriteResult> | undefined,
    FormData
  >(updateTopicAction, undefined);

  const [mergeState, mergeAction, mergePending] = useActionState<
    ActionResult<TopicMergeResultView> | undefined,
    FormData
  >(mergeTopicAction, undefined);

  const merged = topic.mergedIntoId !== null;

  return (
    <article className={`space-y-2 border-t border-border py-3 ${merged ? 'opacity-60' : ''}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{topic.name}</h3>
          <p className="font-mono text-xs text-foreground-subtle">{topic.slug}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge mono size="sm" tone={topic.status === 'active' ? 'success' : 'neutral'}>
            {topic.status}
          </Badge>
          {merged ? (
            <Badge mono size="sm" tone="warning">
              merged
            </Badge>
          ) : null}
        </div>
      </header>

      {canEdit && !merged ? (
        <details className="space-y-3">
          <summary className="cursor-pointer text-xs text-foreground-muted">Edit or merge</summary>

          <div className="space-y-4 pt-3">
            <form
              action={saveAction}
              className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_10rem_auto]"
            >
              {csrfField}
              <input type="hidden" name="id" value={topic.id} />
              <Input
                name="name"
                label="Name"
                defaultValue={topic.name}
                error={fieldError(saveState, 'name')}
              />
              <Input
                name="slug"
                label="Slug"
                mono
                defaultValue={topic.slug}
                error={fieldError(saveState, 'slug')}
              />
              <Select
                name="status"
                label="Status"
                defaultValue={topic.status}
                options={[
                  { value: 'active', label: 'active' },
                  { value: 'disabled', label: 'disabled' },
                ]}
              />
              <Button type="submit" loading={savePending}>
                Save
              </Button>
            </form>
            <FormMessage state={saveState} success="Saved." />

            <form
              action={mergeAction}
              className="grid items-end gap-3 border-t border-border pt-3 sm:grid-cols-[1fr_1fr_auto]"
            >
              {csrfField}
              <input type="hidden" name="id" value={topic.id} />
              <Select
                name="targetId"
                label="Fold this topic into"
                options={[
                  { value: '', label: '— pick a topic —' },
                  ...mergeTargets.map((target) => ({ value: target.id, label: target.name })),
                ]}
                hint="This row stops existing independently; its assignments move."
              />
              <Input
                name="reason"
                label="Reason"
                hint="Recorded in the audit log. A merge has no undo button."
                error={fieldError(mergeState, 'reason')}
              />
              <Button type="submit" variant="secondary" loading={mergePending}>
                Merge
              </Button>
            </form>
            <FormMessage
              state={mergeState}
              success={
                mergeState?.ok === true
                  ? `Merged — ${mergeState.data.reassigned} assignment(s) moved, ${mergeState.data.deduplicated} dropped as duplicates.`
                  : undefined
              }
            />
          </div>
        </details>
      ) : null}

      {merged ? (
        <p className="text-xs text-foreground-muted">
          Folded into another topic. The row stays so an accidental merge is findable — its
          assignments now point at <span className="font-mono">{topic.mergedIntoId}</span>.
        </p>
      ) : null}
    </article>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
