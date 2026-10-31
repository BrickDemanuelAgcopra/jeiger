'use client';

/**
 * One flag: its rule, and the form that changes it.
 *
 * ## The editor is drawn from a permission, never from a role
 *
 * `canEdit` is `can(session, 'permission.flag.edit')`, resolved once by the
 * page. A Read-only Auditor holds `permission.flag.read` and not the edit half,
 * so this renders the values and no controls — which is P31's third acceptance
 * criterion, and it is true by construction rather than by a list of roles this
 * component would otherwise have to carry.
 *
 * ## The rule and the resolution are shown separately
 *
 * `state: rollout, 10%` is the rule. "On for you" is what `/flags/evaluate`
 * answers for *this* operator, in this context. They routinely disagree and
 * both are correct, so presenting the second as the flag's state would be the
 * single most misleading thing this screen could do.
 *
 * ## Targeting is a textarea of JSON
 *
 * A dimension-by-dimension builder would be eleven controls whose combinations
 * are AND across dimensions and OR within one — a rule that is easier to read
 * as the object it is. The action parses it with `FlagTargetingSchema`, the
 * same schema the API validates with, so a typo is refused with the field path
 * rather than silently targeting nobody.
 */

import { useActionState } from 'react';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { FLAG_STATES } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { clearFlagAction, setFlagAction, type FlagWriteResult } from '@/actions/flags.actions';
import { FormMessage } from '@/components/form-message';
import type { AdminFlag } from '@/lib/server/flags';

export function FlagRow({
  flag,
  resolved,
  canEdit,
  csrfField,
}: {
  readonly flag: AdminFlag;
  /** How `/flags/evaluate` answers for this operator, when it could be read. */
  readonly resolved: boolean | undefined;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [saveState, saveAction, savePending] = useActionState<
    ActionResult<FlagWriteResult> | undefined,
    FormData
  >(setFlagAction, undefined);

  const [clearState, clearAction, clearPending] = useActionState<
    ActionResult<FlagWriteResult> | undefined,
    FormData
  >(clearFlagAction, undefined);

  return (
    <article className="space-y-3 border-t border-border py-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-mono text-sm font-medium" id={`flag-${flag.key}`}>
            {flag.key}
          </h3>
          <p className="text-sm text-foreground-muted">{flag.description}</p>
          <p className="text-xs text-foreground-subtle">{flag.source}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge mono size="sm" tone={flag.state === 'enabled' ? 'success' : 'neutral'}>
            {flag.state}
          </Badge>
          {flag.state === 'rollout' ? <Badge mono size="sm">{`${flag.rolloutPct}%`}</Badge> : null}
          {flag.stored ? null : (
            /*
             * "No decision has been made about this" is different from "somebody
             * turned it off", and the difference is what an operator needs
             * before deciding whether to touch it.
             */
            <Badge mono size="sm" tone="warning">
              unset
            </Badge>
          )}
          {resolved === undefined ? null : (
            <Badge mono size="sm" tone={resolved ? 'uv' : 'neutral'}>
              {resolved ? 'on for you' : 'off for you'}
            </Badge>
          )}
        </div>
      </header>

      {flag.gates.length > 0 ? (
        <p className="text-xs text-foreground-muted">
          Gates: <span className="font-mono">{flag.gates.join(', ')}</span> — turning this off
          refuses those capabilities at step 1 of the <span className="font-mono">can()</span>{' '}
          pipeline.
        </p>
      ) : null}

      {canEdit ? (
        <div className="space-y-3">
          {/*
           * Keyed by the stored rule. React resets a form once its action
           * settles, and a native <select> resets to the option it was first
           * drawn with: without the remount a saved "enabled" snapped back to
           * "disabled" on screen, and the next Save wrote that back
           * (owner, 2026-10-31).
           */}
          <form
            key={`${flag.state}|${flag.rolloutPct}|${JSON.stringify(flag.targeting)}|${flag.updatedAt ?? ''}`}
            action={saveAction}
            className="grid gap-3 sm:grid-cols-[10rem_8rem_1fr_auto]"
          >
            {csrfField}
            <input type="hidden" name="key" value={flag.key} />

            <Select
              name="state"
              label="State"
              defaultValue={flag.state}
              options={FLAG_STATES.map((state) => ({ value: state, label: state }))}
            />
            <Input
              name="rolloutPct"
              label="Rollout %"
              type="number"
              min={0}
              max={100}
              defaultValue={flag.rolloutPct}
              mono
              hint="Only read in rollout."
            />
            <Input
              name="targeting"
              label="Targeting"
              defaultValue={JSON.stringify(flag.targeting)}
              mono
              hint="JSON. Empty means everyone."
              error={fieldError(saveState, 'targeting')}
            />
            <div className="flex items-end">
              <Button type="submit" loading={savePending}>
                Save
              </Button>
            </div>
          </form>

          <FormMessage state={saveState} success="Saved. /flags/evaluate answers the new rule." />

          {flag.stored ? (
            <form action={clearAction} className="flex items-center gap-3">
              {csrfField}
              <input type="hidden" name="key" value={flag.key} />
              <Button type="submit" variant="ghost" size="sm" loading={clearPending}>
                Remove the row
              </Button>
              <span className="text-xs text-foreground-muted">
                Returns this flag to its shipped default, which is off.
              </span>
            </form>
          ) : null}

          <FormMessage state={clearState} success="Removed. This flag is off again." />
        </div>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          <dt className="text-foreground-muted">Targeting</dt>
          <dd className="font-mono break-all">{JSON.stringify(flag.targeting)}</dd>
          <dt className="text-foreground-muted">Last changed</dt>
          <dd className="font-mono">
            {flag.updatedAt ?? 'never'}
            {flag.updatedBy === null ? '' : ` by ${flag.updatedBy}`}
          </dd>
        </dl>
      )}
    </article>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
