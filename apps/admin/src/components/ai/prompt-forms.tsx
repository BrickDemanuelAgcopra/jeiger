'use client';

/**
 * Writing, turning on, turning off and previewing a prompt
 * (`AI-1`, feature map §33 · P84d · TASK-084d).
 *
 * ## The feature-key checkbox is a real decision, not an empty box
 *
 * `ai_prompts.feature_key` became nullable at P84b so that a prompt nobody
 * triggers — a nightly business digest, a lead summary — can run at all:
 * `can()` resolves plans against an account and a job has none, so naming a key
 * would refuse **every** call at the `plan` step rather than gate anything
 * (q543, q592).
 *
 * An empty text box cannot tell "deliberately ungated" from "not filled in
 * yet", and the difference decides whether the prompt is reachable. So the form
 * asks the question with a `Select` whose values both post, and when the answer
 * is *no key* it says out loud what is left holding the prompt — which is not
 * nothing: `ai.enabled`, a configured provider, `active`, the flag the caller
 * asks, and this row's own daily limit, counted against **one shared bucket**
 * rather than per account, which for an unattended prompt is the real cost
 * ceiling.
 *
 * PRD §12 q592 asks whether the console should *warn* when a prompt a person
 * triggers is written with no key. It does — beneath the control, always
 * visible rather than conditional, because the form cannot know who will
 * trigger the prompt and a warning that only appears sometimes trains people
 * to ignore it.
 */

import { useActionState } from 'react';
import { AI_CAPABILITIES } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  activatePromptAction,
  createPromptVersionAction,
  deactivatePromptAction,
  previewPromptAction,
} from '@/actions/ai.actions';
import { FormMessage } from '@/components/form-message';

type Created = ActionResult<{ readonly key: string; readonly version: number }> | undefined;

/**
 * A new version of a prompt — a new key, or the next version of an existing
 * one. It is **not** activated; see `ai.actions.ts`.
 */
export function PromptVersionForm({
  csrfField,
  defaultKey,
  featureKeys,
}: {
  readonly csrfField: React.ReactNode;
  /** Prefilled and read-only on a key's own page. */
  readonly defaultKey?: string;
  readonly featureKeys: readonly string[];
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Created, FormData>(
    createPromptVersionAction,
    undefined,
  );

  return (
    <form action={action} className="space-y-3" data-testid="prompt-version-form">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="key"
          label="Prompt key"
          required
          mono
          readOnly={defaultKey !== undefined}
          defaultValue={defaultKey ?? ''}
          hint="Dotted lower_snake_case — business.digest, event.description. There is no catalogue: the feature that runs it names it."
          error={fieldError(state, 'key')}
        />
        <Select
          name="capability"
          label="Capability"
          defaultValue="chat"
          options={AI_CAPABILITIES.map((value) => ({ value, label: value }))}
        />
        <Input
          name="description"
          label="What it is for"
          maxLength={2_000}
          hint="Free text, for whoever reads this table next."
          error={fieldError(state, 'description')}
        />
        <Input
          name="model"
          label="Pin a model"
          mono
          hint="Empty follows ai.models for the capability, which is the better default."
          error={fieldError(state, 'model')}
        />
      </div>

      <TemplateField state={state} />

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          name="gated"
          label="Gate on a plan capability?"
          defaultValue="true"
          options={[
            { value: 'true', label: 'Yes — ask can() for the key below' },
            { value: 'false', label: 'No — nobody triggers this prompt' },
          ]}
        />
        <Select
          name="featureKey"
          label="Feature key"
          defaultValue=""
          options={[
            { value: '', label: '— none —' },
            ...featureKeys.map((value) => ({ value, label: value })),
          ]}
        />
      </div>
      <p className="text-xs text-foreground-muted">
        Answer <strong>No</strong> only for a prompt a background job runs. A job has no account, so
        a key would refuse every call at <span className="font-mono">can()</span>&rsquo;s{' '}
        <span className="font-mono">plan</span> step rather than gate anything. What still holds an
        ungated prompt: <span className="font-mono">ai.enabled</span>, a configured provider,{' '}
        <span className="font-mono">active</span>, the flag its caller asks, and the daily limit
        below — which is then counted against <strong>one shared bucket</strong> instead of per
        account, and is the only real cost ceiling such a prompt has.
      </p>

      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          name="dailyLimit"
          label="Calls per account per UTC day"
          type="number"
          min={1}
          mono
          hint="Empty means only can() bounds it."
          error={fieldError(state, 'dailyLimit')}
        />
        <Input
          name="tokenLimit"
          label="Input token ceiling"
          type="number"
          min={1}
          mono
          hint="May only lower ai.max_input_tokens, never raise it."
          error={fieldError(state, 'tokenLimit')}
        />
        <Input
          name="planRequired"
          label="Plan (label only)"
          mono
          hint="Shown to operators. Never read by the engine — the gate is the feature key."
          error={fieldError(state, 'planRequired')}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <JsonField
          name="params"
          label="params"
          hint="temperature, topP, stopSequences, system. JSON object."
          state={state}
        />
        <JsonField
          name="guardrails"
          label="guardrails"
          hint="PII scrubbing, deny lists and the output ceiling. JSON object."
          state={state}
        />
      </div>

      <Button type="submit" loading={pending}>
        Save version (not yet active)
      </Button>
      <FormMessage
        state={state}
        success="Saved. Read it back, preview it, then turn it on — nothing runs it until you do."
      />
    </form>
  );
}

function TemplateField({ state }: { readonly state: Created }): React.JSX.Element {
  const error = fieldError(state, 'template');
  return (
    <div className="grid gap-1.5">
      <label htmlFor="prompt-template" className="type-caption text-foreground-muted">
        Template — {'{{variable}}'} placeholders only, deliberately not Handlebars
      </label>
      <textarea
        id="prompt-template"
        name="template"
        rows={10}
        required
        aria-describedby="prompt-template-error"
        className="w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none"
      />
      <span id="prompt-template-error" className="text-sm text-danger">
        {error ?? ''}
      </span>
    </div>
  );
}

function JsonField({
  name,
  label,
  hint,
  state,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint: string;
  readonly state: Created;
}): React.JSX.Element {
  const error = fieldError(state, name);
  return (
    <div className="grid gap-1.5">
      <label htmlFor={`prompt-${name}`} className="type-caption text-foreground-muted">
        {label} — {hint}
      </label>
      <textarea
        id={`prompt-${name}`}
        name={name}
        rows={3}
        aria-describedby={`prompt-${name}-error`}
        className="w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none"
      />
      <span id={`prompt-${name}-error`} className="text-sm text-danger">
        {error ?? ''}
      </span>
    </div>
  );
}

/**
 * Turn one version on.
 *
 * No `FormMessage`: success navigates, because the button that did it unmounts
 * with the row's state. The page renders the outcome off the URL.
 */
export function ActivateForm({
  id,
  promptKey,
  csrfField,
}: {
  readonly id: string;
  readonly promptKey: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    activatePromptAction,
    undefined,
  );
  return (
    <form action={action} className="inline-flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="key" value={promptKey} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Turn on
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/** Leave a key with no active version. Its history stands. */
export function DeactivateForm({
  promptKey,
  csrfField,
}: {
  readonly promptKey: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    deactivatePromptAction,
    undefined,
  );
  return (
    <form action={action} className="inline-flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="key" value={promptKey} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        Turn off
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/**
 * Render the active version with values, as the model would receive it.
 *
 * The answer is the point, so this one reports in place. What comes back is
 * **after PII scrubbing**, and the counts say how many of each kind were
 * removed and never what — the same discipline the usage log keeps.
 */
export function PreviewForm({
  promptKey,
  variables,
  csrfField,
}: {
  readonly promptKey: string;
  readonly variables: readonly string[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<unknown> | undefined, FormData>(
    previewPromptAction,
    undefined,
  );
  const preview = state?.ok === true ? asPreview(state.data) : undefined;

  return (
    <form action={action} className="space-y-3" data-testid="prompt-preview-form">
      {csrfField}
      <input type="hidden" name="key" value={promptKey} />
      <div className="grid gap-1.5">
        <label htmlFor="preview-variables" className="type-caption text-foreground-muted">
          Values, as a JSON object. This template reads:{' '}
          {variables.length === 0 ? 'no variables' : variables.join(', ')}
        </label>
        <textarea
          id="preview-variables"
          name="variables"
          rows={3}
          defaultValue={sampleFor(variables)}
          className="w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none"
        />
      </div>
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Render it
      </Button>
      <FormMessage state={state} />
      {preview === undefined ? null : (
        <div className="space-y-2" data-testid="prompt-preview">
          <p className="text-sm">
            {preview.estimatedTokens.toLocaleString('en')} estimated input tokens against a ceiling
            of {preview.maxInputTokens.toLocaleString('en')} —{' '}
            <strong>{preview.withinLimit ? 'within it' : 'over it, and would be refused'}</strong>.
          </p>
          <pre className="max-h-80 overflow-auto rounded-card border border-border bg-surface-muted p-2 font-mono text-xs whitespace-pre-wrap">
            {preview.text}
          </pre>
          <p className="text-xs text-foreground-muted">
            {Object.keys(preview.redactions).length === 0
              ? 'The scrubber removed nothing.'
              : `The scrubber removed: ${Object.entries(preview.redactions)
                  .map(([kind, count]) => `${count} ${kind}`)
                  .join(', ')} — counts only, never what.`}
          </p>
        </div>
      )}
    </form>
  );
}

interface Preview {
  readonly text: string;
  readonly redactions: Readonly<Record<string, number>>;
  readonly estimatedTokens: number;
  readonly maxInputTokens: number;
  readonly withinLimit: boolean;
}

/** The action answers `unknown`; a shape that is not a preview draws nothing. */
function asPreview(value: unknown): Preview | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const row = value as Partial<Preview>;
  return typeof row.text === 'string' &&
    typeof row.estimatedTokens === 'number' &&
    typeof row.maxInputTokens === 'number' &&
    typeof row.withinLimit === 'boolean' &&
    typeof row.redactions === 'object' &&
    row.redactions !== null
    ? (row as Preview)
    : undefined;
}

function sampleFor(variables: readonly string[]): string {
  return JSON.stringify(Object.fromEntries(variables.map((name) => [name, ''])), null, 2);
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
