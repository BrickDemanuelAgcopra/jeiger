'use client';

/**
 * One report against a listing (`BIZ-7`, feature map §8).
 *
 * ## Two desks, one table
 *
 * `reportQueueOf` maps a report's kind onto a desk: a `suggested_edit` goes to
 * edit review, a `duplicate` or `fraud` to investigation. The queue travels on
 * the row rather than being recomputed here, so the console and the API cannot
 * disagree about which desk something is on.
 *
 * ## "Apply" is one button because the API re-validates
 *
 * `POST reports/:id/apply` runs a stranger's proposed edit through the same
 * `BusinessService.update` an owner uses — the same lengths, the same limits,
 * the same coordinate checks. That is what makes a one-click apply safe rather
 * than a form somebody has to retype and could mistype.
 *
 * The payload is printed as data. It is a stranger's suggested text about
 * somebody else's business, read by an operator with editing powers.
 */

import { useActionState } from 'react';
import { Badge, Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { applyBusinessEditAction, resolveBusinessReportAction } from '@/actions/businesses.actions';
import { FormMessage } from '@/components/form-message';
import type { AdminBusinessReport } from '@/lib/server/businesses';

export function ReportRow({
  report,
  canDecide,
  csrfField,
}: {
  readonly report: AdminBusinessReport;
  readonly canDecide: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [applyState, applyAction, applyPending] = useActionState<
    ActionResult<{ id: string }> | undefined,
    FormData
  >(applyBusinessEditAction, undefined);

  const [resolveState, resolveAction, resolvePending] = useActionState<
    ActionResult<{ id: string; status: string }> | undefined,
    FormData
  >(resolveBusinessReportAction, undefined);

  return (
    <article className="space-y-2 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="font-mono text-sm">{report.kind}</h3>
          <p className="font-mono text-xs break-all text-foreground-subtle">
            {report.businessId} · by {report.reporterUserId ?? 'anonymous'}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge mono size="sm" tone={report.queue === 'edit_review' ? 'neutral' : 'warning'}>
            {report.queue}
          </Badge>
          <Badge mono size="sm">
            {report.status}
          </Badge>
          {report.caseId === null ? null : (
            <Badge mono size="sm" tone="uv">
              case
            </Badge>
          )}
        </div>
      </header>

      <pre className="overflow-x-auto rounded-card bg-surface-muted p-2 font-mono text-xs whitespace-pre-wrap">
        {JSON.stringify(report.payload, null, 2)}
      </pre>

      {report.resolution === null ? null : (
        <p className="text-xs text-foreground-muted">Resolution: {report.resolution}</p>
      )}

      {canDecide ? (
        <div className="space-y-2">
          {report.kind === 'suggested_edit' ? (
            <form action={applyAction} className="flex flex-wrap items-center gap-3">
              {csrfField}
              <input type="hidden" name="reportId" value={report.id} />
              <Button type="submit" size="sm" variant="secondary" loading={applyPending}>
                Apply this edit
              </Button>
              <span className="text-xs text-foreground-muted">
                Runs through the same update an owner uses, so it is held to the same limits.
              </span>
              <FormMessage state={applyState} success="Applied to the listing." />
            </form>
          ) : null}

          <form action={resolveAction} className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
            {csrfField}
            <input type="hidden" name="reportId" value={report.id} />
            <Input
              name="resolution"
              label="Resolution"
              hint="What was done, in a sentence. Stored on the row."
              error={fieldError(resolveState, 'resolution')}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                name="status"
                value="investigating"
                size="sm"
                variant="ghost"
                loading={resolvePending}
              >
                Pick up
              </Button>
              <Button
                type="submit"
                name="status"
                value="actioned"
                size="sm"
                loading={resolvePending}
              >
                Actioned
              </Button>
              <Button
                type="submit"
                name="status"
                value="dismissed"
                size="sm"
                variant="secondary"
                loading={resolvePending}
              >
                Dismiss
              </Button>
            </div>
          </form>
          <FormMessage state={resolveState} success="Resolved." />
        </div>
      ) : null}
    </article>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
