'use client';

/**
 * One template row: its copy, and a preview of what it renders (`NOT-1`).
 *
 * ## The preview substitutes, it does not render
 *
 * Handlebars-then-MJML happens at *dispatch*, in the worker, so a channel job
 * carries finished text. Reproducing that here would mean a second renderer
 * whose output could disagree with what is actually sent — which is worse than
 * no preview at all. So this substitutes each declared variable with a visible
 * placeholder and shows the result **as text**: enough to see whether the
 * sentences read, honest about not being the final render.
 *
 * It is deliberately not `dangerouslySetInnerHTML`. An email body is markup an
 * administrator typed, and this is the console with the most privilege in the
 * platform.
 *
 * ## Versions are bumped by the API, and the number is shown
 *
 * Every save increments `version` and writes `admin_audit` with both sides, so
 * "what did we send last Tuesday" is answerable. The console shows the number
 * rather than a history list, and links to the audit log for the history — one
 * viewer for one table.
 */

import { useActionState, useState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Checkbox, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  deleteTemplateAction,
  setTemplateAction,
  type TemplateWriteResult,
} from '@/actions/notifications.actions';
import { FormMessage } from '@/components/form-message';
import { substitutePlaceholders } from '@/lib/template-variables';
import type { AdminTemplate } from '@/lib/notification-catalogue';

export function TemplateEditor({
  template,
  canEdit,
  csrfField,
}: {
  readonly template: AdminTemplate;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);

  const [saveState, saveAction, savePending] = useActionState<
    ActionResult<TemplateWriteResult> | undefined,
    FormData
  >(setTemplateAction, undefined);

  const [deleteState, deleteAction, deletePending] = useActionState<
    ActionResult<{ key: string }> | undefined,
    FormData
  >(deleteTemplateAction, undefined);

  return (
    <article className="space-y-3 border-t border-border py-4">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="font-mono text-sm font-medium">
            {template.channel} · {template.locale}
          </h3>
          <p className="text-xs text-foreground-muted">{template.description}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge mono size="sm" tone={template.enabled ? 'success' : 'neutral'}>
            {template.enabled ? 'enabled' : 'disabled'}
          </Badge>
          {template.stored ? (
            <Badge mono size="sm">{`v${template.version}`}</Badge>
          ) : (
            /*
             * "Nobody has written copy for this" is not "an administrator
             * disabled it", and only the second is a decision. A console that
             * showed both as "disabled" would have somebody enable a template
             * with an empty body.
             */
            <Badge mono size="sm" tone="warning">
              no row
            </Badge>
          )}
          {template.transactional ? (
            <Badge mono size="sm" tone="uv">
              transactional
            </Badge>
          ) : null}
          {template.placeholder ? (
            <Badge mono size="sm" tone="warning">
              placeholder
            </Badge>
          ) : null}
        </div>
      </header>

      <p className="text-xs text-foreground-muted">
        Variables:{' '}
        {template.variables.length === 0 ? (
          <span className="text-foreground-subtle">none</span>
        ) : (
          <span className="font-mono">{template.variables.join(', ')}</span>
        )}
        {template.transactional ? (
          <>
            {' · '}This family ignores the recipient&rsquo;s category preference. Suppression still
            applies.
          </>
        ) : null}
      </p>

      {canEdit ? (
        <div className="space-y-3">
          <form action={saveAction} className="space-y-3">
            {csrfField}
            <input type="hidden" name="key" value={template.key} />
            <input type="hidden" name="channel" value={template.channel} />
            <input type="hidden" name="locale" value={template.locale} />

            <Input
              name="subject"
              label="Subject"
              value={subject}
              onChange={(event) => {
                setSubject(event.currentTarget.value);
              }}
              hint="Email only. Ignored by the other channels."
              error={fieldError(saveState, 'subject')}
            />

            <div className="grid gap-1.5">
              <label
                htmlFor={`body-${template.key}-${template.channel}-${template.locale}`}
                className="type-caption text-foreground-muted"
              >
                Body
              </label>
              <textarea
                id={`body-${template.key}-${template.channel}-${template.locale}`}
                name="body"
                rows={8}
                value={body}
                onChange={(event) => {
                  setBody(event.currentTarget.value);
                }}
                className="w-full rounded-card border border-border bg-surface p-2 font-mono text-xs text-foreground outline-none"
              />
              {bodyError(saveState) === undefined ? (
                <span className="type-caption text-foreground-subtle">
                  Handlebars, then MJML for email. Rendered at dispatch, in the worker.
                </span>
              ) : (
                <span role="alert" className="type-caption text-danger">
                  {bodyError(saveState)}
                </span>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                name="deepLinkTpl"
                label="Deep link"
                mono
                defaultValue={template.deepLinkTpl ?? ''}
                hint="Where a push or an inbox item opens to."
                error={fieldError(saveState, 'deepLinkTpl')}
              />
              <Input
                name="sender"
                label="Sender"
                mono
                defaultValue={template.sender ?? ''}
                hint="Overrides the channel default."
                error={fieldError(saveState, 'sender')}
              />
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <Checkbox
                name="enabled"
                label="Enabled"
                description="Disabled keeps the copy and stops the sending."
                defaultChecked={template.enabled}
              />
              <Button type="submit" loading={savePending}>
                Save
              </Button>
            </div>

            <FormMessage
              state={saveState}
              success={
                saveState?.ok === true
                  ? saveState.data.unknownVariables.length === 0
                    ? `Saved as v${saveState.data.version}.`
                    : `Saved as v${saveState.data.version} — but ${saveState.data.unknownVariables.join(', ')} ${saveState.data.unknownVariables.length === 1 ? 'is' : 'are'} not declared by this trigger and will render as nothing.`
                  : undefined
              }
            />
          </form>

          {template.stored ? (
            <form action={deleteAction} className="flex flex-wrap items-center gap-3">
              {csrfField}
              <input type="hidden" name="key" value={template.key} />
              <input type="hidden" name="channel" value={template.channel} />
              <input type="hidden" name="locale" value={template.locale} />
              <Button type="submit" size="sm" variant="ghost" loading={deletePending}>
                Remove this row
              </Button>
              <span className="text-xs text-foreground-muted">
                Not the same as disabling: the next send falls down the locale ladder, or logs{' '}
                <span className="font-mono">no_template</span>.
              </span>
              <FormMessage state={deleteState} success="Removed." />
            </form>
          ) : null}
        </div>
      ) : (
        <pre className="overflow-x-auto rounded-card bg-surface-muted p-3 font-mono text-xs whitespace-pre-wrap">
          {template.body.length === 0 ? '(no copy written)' : template.body}
        </pre>
      )}

      <details>
        <summary className="cursor-pointer text-xs text-foreground-muted">
          Preview with placeholder values
        </summary>
        <div className="space-y-2 pt-2">
          {subject.length === 0 ? null : (
            <p className="text-sm font-medium">{preview(subject, template.variables)}</p>
          )}
          <pre className="overflow-x-auto rounded-card bg-surface-muted p-3 text-xs whitespace-pre-wrap">
            {preview(body, template.variables)}
          </pre>
          <p className="text-xs text-foreground-muted">
            Shown as text, and substituted rather than rendered — the real render is Handlebars then
            MJML at dispatch, and a second renderer here could disagree with what is actually sent.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={
                `/system/audit-logs?entityType=notification_template&entityId=${encodeURIComponent(template.key)}` as Route
              }
            >
              Every previous version
            </Link>{' '}
            is in the audit log.
          </p>
        </div>
      </details>
    </article>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}

function bodyError(state: ActionResult<unknown> | undefined): string | undefined {
  return fieldError(state, 'body');
}

/**
 * The copy with its declared variables filled in, or a sentence saying there
 * is none.
 *
 * An empty body is a template nobody has written, and a blank preview pane
 * reads as a broken preview rather than as an empty template.
 */
function preview(source: string, variables: readonly string[]): string {
  if (source.length === 0) return '(no copy written)';
  return substitutePlaceholders(source, variables);
}
