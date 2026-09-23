'use client';

/**
 * The two controls on T&S ▸ Spam/Fraud/Deception (`TS-3` · P85e · TASK-085e).
 *
 * Neither acts on a person. {@link MarkDetection} records whether a detector
 * was right, which is the only thing that makes its threshold measurable;
 * {@link ModelVersionForm} writes and activates the weights the Deception
 * Detector scores with. Deciding the *case* a finding opened is the Moderation
 * Queue's, behind that desk's own permission, and the row links there.
 *
 * ## Both of these are rendered only where the operator may use them
 *
 * The page asks `permission.case.manage` before drawing either, and the action
 * asks again. The first is what keeps a Read-only Auditor from seeing a control
 * that would 403; the second is what makes it a security decision rather than a
 * rendering one.
 *
 * ## Why every form carries the filters
 *
 * Each of these redirects on success, because `revalidatePath` refreshes
 * nothing on a dynamic page (P83d). The three hidden fields are what let the
 * redirect land back on the list the operator was reading rather than at the
 * top of an unfiltered one — and the destination is rebuilt from the closed
 * lists in the action, never from a path submitted here.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  activateDetectionModelAction,
  markDetectionAction,
  writeDetectionModelAction,
} from '@/actions/detections.actions';
import { FormMessage } from '@/components/form-message';
import {
  VERDICT_LABELS,
  type DetectionFilters,
  type DetectionVerdict,
} from '@/lib/detections-console';

/** The three filters, as hidden fields, so a redirect keeps the page. */
function FilterFields({ filters }: { readonly filters: DetectionFilters }): React.JSX.Element {
  return (
    <>
      {filters.detector === undefined ? null : (
        <input type="hidden" name="detector" value={filters.detector} />
      )}
      {filters.filed === undefined ? null : (
        <input type="hidden" name="filed" value={String(filters.filed)} />
      )}
      {filters.verdict === undefined ? null : (
        <input type="hidden" name="verdict" value={filters.verdict} />
      )}
    </>
  );
}

/**
 * Right or wrong, on one finding.
 *
 * Two buttons in one form rather than a select and a submit: the whole control
 * is two words, and a two-option dropdown is a worse way to ask a yes-or-no
 * question than two buttons are. The field is `mark` and not `verdict`, because
 * `verdict` is also the name of the console's own filter and a form carrying
 * both would send two values under one key.
 */
export function MarkDetection({
  detectionId,
  current,
  filters,
  csrfField,
}: {
  readonly detectionId: string;
  readonly current: DetectionVerdict | undefined;
  readonly filters: DetectionFilters;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    markDetectionAction,
    undefined,
  );

  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      {csrfField}
      <input type="hidden" name="detectionId" value={detectionId} />
      <FilterFields filters={filters} />
      {(['true_positive', 'false_positive'] as const).map((verdict) => (
        <Button
          key={verdict}
          type="submit"
          name="mark"
          value={verdict}
          size="sm"
          variant={current === verdict ? 'primary' : 'secondary'}
          loading={pending}
        >
          {VERDICT_LABELS[verdict]}
        </Button>
      ))}
      {/*
       * A refusal is a sentence beside the buttons. There is no success message
       * because there is no success render: the action redirects, and this form
       * is replaced by the row it just changed.
       */}
      <FormMessage state={state} />
    </form>
  );
}

/**
 * Write a new version of a detector's parameters, or activate a written one.
 *
 * The JSON is checked for being JSON here and for being *right* at the API,
 * with the key's own schema — restating the seven weights and their bounds in
 * this file would be a second copy of a rule that already exists in
 * `@jeiger/contracts`, and the two would drift the first time a signal was
 * added.
 *
 * The textarea starts from the parameters **in force**, so an operator edits a
 * number rather than composing an object from memory. Writing does not
 * activate: a version is immutable once written, and a form that started
 * scoring people on save would give nobody a chance to read back what they had
 * typed.
 */
export function ModelVersionForm({
  detectorKey,
  current,
  filters,
  csrfField,
}: {
  readonly detectorKey: string;
  readonly current: unknown;
  readonly filters: DetectionFilters;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    writeDetectionModelAction,
    undefined,
  );

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="key" value={detectorKey} />
      <FilterFields filters={filters} />

      {/*
       * A plain `textarea`, because `@jeiger/ui` exports none — the same
       * discovery P81b made about a design-system utility that exists in one
       * app and not another. `prompt-forms.tsx` styles its JSON fields exactly
       * this way, so this matches rather than inventing a second look.
       */}
      <div className="grid gap-1.5">
        <label htmlFor="detection-params" className="type-caption text-foreground-muted">
          Parameters &mdash; JSON, checked against this detector&rsquo;s own schema by the API
        </label>
        <textarea
          id="detection-params"
          name="params"
          rows={12}
          required
          defaultValue={JSON.stringify(current, null, 2)}
          aria-describedby="detection-params-error"
          className="w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none"
        />
        <span id="detection-params-error" className="text-sm text-danger">
          {fieldError(state, 'params') ?? ''}
        </span>
      </div>

      <Input
        name="notes"
        label="Notes"
        maxLength={2000}
        hint="Why these numbers, for whoever tunes them next. Optional."
      />

      <FormMessage state={state} />

      <Button type="submit" loading={pending}>
        Write version
      </Button>
    </form>
  );
}

/** Make one written version the one that scores. */
export function ActivateVersion({
  versionId,
  filters,
  csrfField,
}: {
  readonly versionId: string;
  readonly filters: DetectionFilters;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    activateDetectionModelAction,
    undefined,
  );

  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="versionId" value={versionId} />
      <FilterFields filters={filters} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Activate
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
