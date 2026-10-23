'use client';

/**
 * One configuration key: its rows, its default, and the form that writes it.
 *
 * ## The scope is always visible and always submitted
 *
 * A key resolves **brand > plan > region > global**, so "set this to 5" is not a
 * complete instruction. Every row here names the scope it holds, and the editor
 * carries a scope field with no silent default — an operator who edits while
 * looking at a `region:GB` row and writes `global` should be able to see that
 * they did, and the audit entry records `<key>@<scope>` either way.
 *
 * ## A key with no catalogued default is marked before it is edited
 *
 * `requiresAdministratorValue` means reading the key **throws** until somebody
 * supplies a value. Removing its last row is therefore not "reset to default" —
 * there is no default — it is breaking the next read. The remove button says so
 * rather than being hidden, because there are legitimate reasons to do it.
 *
 * ## Values are JSON
 *
 * The catalogue's schemas are numbers, booleans, arrays and records, so one
 * textarea validated by `parseConfigValue` — the catalogue's *own* validator —
 * beats a widget per type that would still have to fall back to text for
 * `cron.schedules`. The action runs that validator before the API does, so a
 * refusal carries the catalogue's reason ("best_of must be odd so a match
 * cannot draw") rather than a generic 422.
 *
 * ## The rows come from the row's own answers
 *
 * Neither action revalidates Global Settings (one save re-rendered all ~600
 * rows, TASK-161), so the list shown here is the page's read, then each
 * answer applied by `rowsAfter` as the action returns. A newer page read (a
 * reload, a navigation back) replaces it.
 *
 * ## The editor is drawn only when the row is opened
 *
 * Two forms per row on a ~600-row page was ~1,170 live forms, which made the
 * page and every save slow on its own (TASK-161). "Edit" is a disclosure: the
 * forms mount when it opens and unmount when it closes, so a reopened editor
 * starts from the rows as they now stand and never shows an earlier answer.
 */

import { useActionState, useId, useState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  clearConfigAction,
  setConfigAction,
  type ConfigWriteResult,
} from '@/actions/config.actions';
import { FormMessage } from '@/components/form-message';
import { rowsAfter } from '@/lib/config-rows';
import type { ConfigRow, ConfigSetting } from '@/lib/server/config';

export function ConfigSettingRow({
  setting,
  canEdit,
  csrfField,
  refreshesPage = false,
}: {
  readonly setting: ConfigSetting;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
  /**
   * Whether a save re-renders the page the row is on. A screen that shows a
   * slice of the catalogue beside what the slice decides (Dating, Ordering)
   * wants that; Global Settings, which is only rows, must not.
   */
  readonly refreshesPage?: boolean;
}): React.JSX.Element {
  const editorId = useId();
  const [open, setOpen] = useState(false);

  // The page's read, replaced by a newer one; each answer is applied on top.
  const [rows, setRows] = useState<readonly ConfigRow[]>(setting.rows);
  const [read, setRead] = useState(setting.rows);
  if (read !== setting.rows) {
    setRead(setting.rows);
    setRows(setting.rows);
  }

  return (
    <article className="space-y-3 border-t border-border py-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-mono text-sm font-medium">{setting.key}</h3>
          <p className="text-sm text-foreground-muted">{setting.description}</p>
          <p className="text-xs text-foreground-subtle">{setting.source}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge mono size="sm">{`scope: ${setting.scope}`}</Badge>
          {setting.requiresAdministratorValue ? (
            <Badge mono size="sm" tone="warning">
              no default
            </Badge>
          ) : null}
          {canEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              // The key in the name, so a list of ~600 is not ~600 "Edit" buttons.
              aria-label={`${open ? 'Close' : 'Edit'} ${setting.key}`}
              aria-expanded={open}
              aria-controls={open ? editorId : undefined}
              onClick={() => setOpen((current) => !current)}
            >
              {open ? 'Close' : 'Edit'}
            </Button>
          ) : null}
        </div>
      </header>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-foreground-muted">Default</dt>
        <dd className="font-mono break-all">
          {setting.requiresAdministratorValue
            ? 'none — an administrator must supply one'
            : json(setting.default)}
        </dd>
      </dl>

      {rows.length === 0 ? (
        <p className="text-xs text-foreground-muted">
          No override. This key resolves from its catalogued default.
        </p>
      ) : (
        <ul className="space-y-1 text-xs">
          {rows.map((row) => (
            <li key={row.scope} className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-mono">{row.scope}</span>
              <span className="font-mono break-all">{json(row.value)}</span>
              <span className="text-foreground-subtle">
                {row.updatedAt}
                {row.updatedBy === null ? ' (seeded)' : ` by ${row.updatedBy}`}
              </span>
              <Link
                className="text-link underline underline-offset-2"
                href={
                  `/system/audit-logs?entityType=config&entityId=${encodeURIComponent(
                    `${setting.key}@${row.scope}`,
                  )}` as Route
                }
              >
                history
              </Link>
            </li>
          ))}
        </ul>
      )}

      {canEdit && open ? (
        <ConfigEditor
          id={editorId}
          setting={setting}
          rows={rows}
          csrfField={csrfField}
          refreshesPage={refreshesPage}
          onAnswer={(result) => setRows((current) => rowsAfter(current, result))}
        />
      ) : null}
    </article>
  );
}

/** The two forms, mounted only while the row is open. */
function ConfigEditor({
  id,
  setting,
  rows,
  csrfField,
  refreshesPage,
  onAnswer,
}: {
  readonly id: string;
  readonly setting: ConfigSetting;
  readonly rows: readonly ConfigRow[];
  readonly csrfField: React.ReactNode;
  readonly refreshesPage: boolean;
  readonly onAnswer: (result: ConfigWriteResult) => void;
}): React.JSX.Element {
  const [saveState, saveAction, savePending] = useActionState<
    ActionResult<ConfigWriteResult> | undefined,
    FormData
  >(async (previous, form) => {
    const result = await setConfigAction(previous, form);
    if (result.ok) onAnswer(result.data);
    return result;
  }, undefined);

  const [clearState, clearAction, clearPending] = useActionState<
    ActionResult<ConfigWriteResult> | undefined,
    FormData
  >(async (previous, form) => {
    const result = await clearConfigAction(previous, form);
    if (result.ok) onAnswer(result.data);
    return result;
  }, undefined);

  return (
    <div id={id} className="space-y-3">
      <form action={saveAction} className="grid gap-3 sm:grid-cols-[12rem_1fr_auto]">
        {csrfField}
        <input type="hidden" name="key" value={setting.key} />
        {refreshesPage ? <input type="hidden" name="refresh" value="1" /> : null}

        <Input
          name="scope"
          label="Scope"
          defaultValue="global"
          mono
          hint="global, region:GB, plan:…, brand:…"
          error={fieldError(saveState, 'scope')}
        />
        <Input
          name="value"
          label="Value"
          mono
          defaultValue={json(rows[0]?.value ?? setting.default)}
          hint="JSON."
          error={fieldError(saveState, 'value')}
        />
        <div className="flex items-end">
          <Button type="submit" loading={savePending}>
            Save
          </Button>
        </div>
      </form>

      <FormMessage state={saveState} success="Saved, and recorded in the audit log." />

      {rows.length > 0 ? (
        <form action={clearAction} className="flex flex-wrap items-end gap-3">
          {csrfField}
          <input type="hidden" name="key" value={setting.key} />
          {refreshesPage ? <input type="hidden" name="refresh" value="1" /> : null}
          <Input
            name="scope"
            label="Remove the row at"
            defaultValue={rows[0]?.scope ?? 'global'}
            mono
            containerClassName="w-48"
          />
          <Button type="submit" variant="ghost" size="sm" loading={clearPending}>
            Remove
          </Button>
          <span className="text-xs text-foreground-muted">
            {setting.requiresAdministratorValue
              ? 'This key has no default — removing its last row makes the next read of it fail.'
              : 'The catalogued default applies again.'}
          </span>
        </form>
      ) : null}

      <FormMessage state={clearState} success="Removed, and recorded in the audit log." />
    </div>
  );
}

/**
 * A value as the text the editor round-trips.
 *
 * A string is shown *with* its quotes, because that is what has to be typed
 * back for it to stay a string — and a value that silently changed type on a
 * save would be the worst failure this editor could have.
 */
function json(value: unknown): string {
  if (value === undefined) return '';
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
