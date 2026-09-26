'use client';

/**
 * Starting a CMS document, and restoring a revision (P90c · `CMS-1`).
 *
 * A create asks for what makes a document distinct — its key, its kind where
 * the type has one — plus a language and a title, and lands on the document's
 * own page: that is where its image fields have a document to upload against
 * (the `cms` media owner is the document, P52's create-then-save). A key from
 * a closed set (a legal kind, a menu) offers only the ones not yet written.
 */

import { startTransition, useActionState } from 'react';
import { Button } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { cmsDocumentAction, createCmsDocumentAction } from '@/actions/cms.actions';
import { FormMessage } from '@/components/form-message';
import {
  CMS_KEY_HINTS,
  CMS_KEY_LABELS,
  CMS_KIND_LABELS,
  cmsStarterNeedsTitle,
  type CmsConsole,
} from '@/lib/cms-consoles';
import { CSRF_FIELD } from '@/lib/csrf-field';

type Result = ActionResult<never> | undefined;
type ServerAction = (previous: Result, form: FormData) => Promise<Result>;

const CONTROL = 'w-full rounded-card border border-border bg-surface px-2 py-1.5 text-sm';

function useKeptForm(action: ServerAction) {
  const [result, dispatch, pending] = useActionState<Result, FormData>(action, undefined);
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } } as const;
}

function errorAt(result: Result, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((error) => error.path === path)?.message;
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error: string | undefined;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      {children}
      {hint === undefined ? null : <span className="text-xs text-foreground-subtle">{hint}</span>}
      <span id={`${id}-error`} className="text-sm text-danger">
        {error ?? ''}
      </span>
    </div>
  );
}

export function CmsCreateForm({
  entry,
  csrf,
  freeKeys,
  defaultLocale,
}: {
  readonly entry: CmsConsole;
  readonly csrf: string;
  /** For a closed key set: the keys not yet written. */
  readonly freeKeys: readonly string[] | undefined;
  readonly defaultLocale: string | undefined;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createCmsDocumentAction);
  const described = (id: string) =>
    errorAt(result, id) === undefined ? undefined : `cms-${id}-error`;

  if (freeKeys !== undefined && freeKeys.length === 0) {
    return (
      <p className="text-sm text-foreground-muted">
        Every {entry.noun} this screen holds already exists; open one from the list to edit it.
      </p>
    );
  }

  return (
    <form {...formProps} className="grid max-w-xl gap-3" data-testid="cms-create">
      <input type="hidden" name={CSRF_FIELD} value={csrf} />
      <input type="hidden" name="console" value={entry.path} />
      <Field
        id="cms-key"
        label={entry.type === 'seo' ? 'Path' : 'Key'}
        hint={CMS_KEY_HINTS[entry.type]}
        error={errorAt(result, 'key')}
      >
        {freeKeys === undefined ? (
          <input
            id="cms-key"
            name="key"
            type="text"
            required
            aria-describedby={described('key')}
            className={`${CONTROL} font-mono`}
          />
        ) : (
          <select id="cms-key" name="key" aria-describedby={described('key')} className={CONTROL}>
            {freeKeys.map((key) => (
              <option key={key} value={key}>
                {CMS_KEY_LABELS[key] ?? key}
              </option>
            ))}
          </select>
        )}
      </Field>
      {entry.kinds === undefined ? null : (
        <Field id="cms-kind" label="Kind" error={errorAt(result, 'kind')}>
          <select
            id="cms-kind"
            name="kind"
            aria-describedby={described('kind')}
            className={CONTROL}
          >
            {entry.kinds.map((kind) => (
              <option key={kind} value={kind}>
                {CMS_KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field
        id="cms-locale"
        label="Language"
        hint={
          defaultLocale === undefined
            ? 'A language tag, like en.'
            : `A language tag. Publishing needs the platform's default, ${defaultLocale}.`
        }
        error={errorAt(result, 'locale')}
      >
        <input
          id="cms-locale"
          name="locale"
          type="text"
          required
          defaultValue={defaultLocale ?? ''}
          aria-describedby={described('locale')}
          className={`${CONTROL} font-mono`}
        />
      </Field>
      {cmsStarterNeedsTitle(entry.type) ? (
        <Field id="cms-title" label="Title" error={errorAt(result, 'title')}>
          <input
            id="cms-title"
            name="title"
            type="text"
            required
            aria-describedby={described('title')}
            className={CONTROL}
          />
        </Field>
      ) : null}
      {entry.type === 'announcement' ? (
        <Field id="cms-message" label="Message" error={errorAt(result, 'message')}>
          <textarea
            id="cms-message"
            name="message"
            rows={3}
            required
            aria-describedby={described('message')}
            className={CONTROL}
          />
        </Field>
      ) : null}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Create draft
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/** Copy one revision back into the draft. Nothing live changes. */
export function CmsRestoreForm({
  entry,
  documentId,
  version,
  csrf,
}: {
  readonly entry: CmsConsole;
  readonly documentId: string;
  readonly version: number;
  readonly csrf: string;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(cmsDocumentAction);
  return (
    <form {...formProps} className="inline-flex items-center gap-2">
      <input type="hidden" name={CSRF_FIELD} value={csrf} />
      <input type="hidden" name="console" value={entry.path} />
      <input type="hidden" name="documentId" value={documentId} />
      <input type="hidden" name="intent" value="restore" />
      <input type="hidden" name="version" value={version} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        Restore version {version} into the draft
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
