'use client';

/**
 * One CMS document's editor (P90c · `CMS-1`; ADR-116).
 *
 * ## The body is state, posted whole
 *
 * The draft is a tree no flat form could carry, so this holds it in React
 * state and posts it as JSON in one hidden field; `cmsDocumentAction` checks
 * it against the contracts schema before the API does. Because every control
 * is controlled, a refusal cannot empty anything — but the form still
 * dispatches from `onSubmit` inside a transition (P88e), so React never resets
 * it, and the pressed button travels as the submitter's `intent`.
 *
 * ## Errors land on their rows
 *
 * A save's 422 names `draft.<path>` and a publish's `missing_default_locale`
 * names `<path>`; both arrive here as body paths, and every control and row
 * draws what is under it. A list above the buttons repeats every error with
 * its path, so an error on a language whose tab is closed is still seen.
 *
 * ## A draft that no longer parses
 *
 * A schema can tighten after a draft was saved. The typed editors need a body
 * of their type, so such a draft opens as JSON text with the schema's reasons
 * above it; saving a corrected body brings the typed editor back.
 *
 * ## Read-only
 *
 * Without `permission.cms.manage` the same editor renders inside a disabled
 * fieldset with no buttons, so a Read-only Auditor reads exactly what an editor
 * would see.
 */

import { startTransition, useActionState, useState } from 'react';
import { Button } from '@jeiger/ui';
import {
  CatalogLocaleSchema,
  CMS_BODY_SCHEMAS,
  cmsBodyLocales,
  type CmsAnnouncementBody,
  type CmsDocumentDetail,
  type CmsHomeSectionBody,
  type CmsNavMenuBody,
  type CmsPageBody,
  type CmsSeoBody,
  type FieldError,
  type LegalDocumentBody,
  type MediaView,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { cmsDocumentAction } from '@/actions/cms.actions';
import {
  AnnouncementEditor,
  LegalBodyEditor,
  NavMenuEditor,
  PageBodyEditor,
  SectionBodyEditor,
  SeoBodyEditor,
  type EditorContext,
} from '@/components/cms/body-editors';
import { CmsUploader } from '@/components/cms/media-picker';
import type { VisibilityOptions } from '@/components/cms/visibility-editor';
import { CSRF_FIELD } from '@/lib/csrf-field';
import type { CmsConsole } from '@/lib/cms-consoles';
import { withLocaleAdded, withLocaleRemoved } from '@/lib/cms-editing';

type Result = ActionResult<never> | undefined;

/** Which types draw pictures, and so carry the uploader. */
const TAKES_PICTURES = new Set(['page', 'legal', 'home_section', 'seo']);

function localesOf(detail: CmsDocumentDetail, body: unknown): string[] {
  try {
    return cmsBodyLocales(detail.type, body);
  } catch {
    return [];
  }
}

export function CmsDocumentEditor({
  entry,
  detail,
  csrf,
  canManage,
  gallery,
  defaultLocale,
  visibility,
}: {
  readonly entry: CmsConsole;
  readonly detail: CmsDocumentDetail;
  readonly csrf: string;
  readonly canManage: boolean;
  readonly gallery: readonly MediaView[];
  /** `locale.default_language`: required for a publish, and never removable here. */
  readonly defaultLocale: string | undefined;
  readonly visibility: VisibilityOptions;
}): React.JSX.Element {
  const [result, dispatch, pending] = useActionState<Result, FormData>(
    cmsDocumentAction,
    undefined,
  );
  const [body, setBody] = useState<unknown>(detail.draft);
  const [dirty, setDirty] = useState(false);
  const [typed] = useState(() => CMS_BODY_SCHEMAS[detail.type].safeParse(detail.draft).success);
  const [raw, setRaw] = useState(() => JSON.stringify(detail.draft, null, 2));
  const [rawError, setRawError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const present = localesOf(detail, body);
  const initialLocale = defaultLocale ?? present[0] ?? 'en';
  const [locale, setLocale] = useState(initialLocale);
  const [newLocale, setNewLocale] = useState('');
  const tabs = [
    ...new Set([...(defaultLocale === undefined ? [] : [defaultLocale]), ...present, locale]),
  ];

  const errors: readonly FieldError[] =
    result !== undefined && !result.ok ? result.fieldErrors : [];
  const change = (next: unknown) => {
    setBody(next);
    setDirty(true);
  };
  const context: EditorContext = {
    locale,
    errors,
    gallery,
    kinds: entry.kinds,
    visibility,
  };

  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget, submitter);
    startTransition(() => {
      dispatch(data);
    });
  };

  let draftJson: string;
  if (typed) {
    draftJson = JSON.stringify(body);
  } else {
    draftJson = raw;
  }

  return (
    <form action={dispatch} onSubmit={onSubmit} className="grid gap-4" data-testid="cms-editor">
      <input type="hidden" name={CSRF_FIELD} value={csrf} />
      <input type="hidden" name="console" value={entry.path} />
      <input type="hidden" name="documentId" value={detail.id} />
      <input type="hidden" name="draft" value={draftJson} />
      <input type="hidden" name="dirty" value={dirty || !typed ? '1' : '0'} />

      {canManage && TAKES_PICTURES.has(detail.type) ? (
        <CmsUploader documentId={detail.id} csrf={csrf} />
      ) : null}

      {typed ? (
        <div className="grid gap-2">
          <fieldset className="flex flex-wrap items-center gap-2">
            <legend className="type-caption float-left mr-2 text-foreground-muted">Language</legend>
            {tabs.map((tab) => (
              <button
                key={tab}
                type="button"
                aria-pressed={tab === locale}
                className={`rounded border px-2 py-0.5 text-sm ${tab === locale ? 'border-brand bg-surface-muted font-medium' : 'border-border'}`}
                onClick={() => {
                  setLocale(tab);
                }}
              >
                {tab}
                {tab === defaultLocale ? ' (default)' : ''}
                {present.includes(tab) ? '' : ' — not written'}
              </button>
            ))}
            {canManage ? (
              <>
                <input
                  type="text"
                  value={newLocale}
                  aria-label="Add a language (a tag like fr or pt-BR)"
                  placeholder="fr"
                  className="w-24 rounded border border-border bg-surface px-2 py-0.5 font-mono text-sm"
                  onChange={(event) => {
                    setNewLocale(event.target.value.trim());
                  }}
                />
                <button
                  type="button"
                  className="rounded border border-border px-2 py-0.5 text-sm disabled:opacity-40"
                  disabled={!CatalogLocaleSchema.safeParse(newLocale).success}
                  onClick={() => {
                    change(withLocaleAdded(detail.type, body, newLocale));
                    setLocale(newLocale);
                    setNewLocale('');
                  }}
                >
                  Add language
                </button>
                {locale !== defaultLocale && present.includes(locale) ? (
                  <button
                    type="button"
                    className="rounded border border-border px-2 py-0.5 text-sm text-danger"
                    onClick={() => {
                      change(withLocaleRemoved(detail.type, body, locale));
                      setLocale(initialLocale);
                    }}
                  >
                    Remove {locale}
                  </button>
                ) : null}
              </>
            ) : null}
          </fieldset>
          {defaultLocale === undefined ? null : (
            <p className="text-xs text-foreground-muted">
              A document is published only when every part of it is written in the platform&apos;s
              default language ({defaultLocale}); readers of any other language fall back to it.
            </p>
          )}
        </div>
      ) : null}

      <fieldset disabled={!canManage} className="min-w-0">
        <legend className="sr-only">Draft</legend>
        {typed ? (
          <TypedEditor type={detail.type} body={body} context={context} onChange={change} />
        ) : (
          <div className="grid gap-2">
            <p role="alert" className="text-sm text-danger">
              This draft no longer fits its schema — probably saved before a rule changed — so it
              opens as JSON. Correct it and save; the form comes back once it fits.
            </p>
            <textarea
              aria-label="Draft (JSON)"
              rows={24}
              value={raw}
              className="w-full rounded-card border border-border bg-surface p-2 font-mono text-xs"
              onChange={(event) => {
                setRaw(event.target.value);
                try {
                  JSON.parse(event.target.value);
                  setRawError(undefined);
                } catch {
                  setRawError('That is not valid JSON yet.');
                }
              }}
            />
            {rawError === undefined ? null : <p className="text-sm text-danger">{rawError}</p>}
          </div>
        )}
      </fieldset>

      {result !== undefined && !result.ok ? (
        <div
          role="alert"
          className="grid gap-1 rounded-card border border-danger p-3"
          data-testid="cms-errors"
        >
          <p className="text-sm text-danger">{result.message}</p>
          {result.fieldErrors.length === 0 ? null : (
            <ul className="list-disc pl-5 text-sm text-danger">
              {result.fieldErrors.map((error) => (
                <li key={`${error.path}:${error.code}:${error.message}`}>
                  <code className="text-xs">
                    {error.path.length === 0 ? '(document)' : error.path}
                  </code>{' '}
                  {error.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            name="intent"
            value="save"
            size="sm"
            variant="secondary"
            disabled={pending || rawError !== undefined}
          >
            Save draft
          </Button>
          <Button
            type="submit"
            name="intent"
            value="publish"
            size="sm"
            disabled={pending || rawError !== undefined}
          >
            {dirty ? 'Save and publish' : 'Publish'}
          </Button>
          {detail.status === 'published' ? (
            <Button
              type="submit"
              name="intent"
              value="unpublish"
              size="sm"
              variant="outline"
              disabled={pending}
            >
              Unpublish
            </Button>
          ) : null}
          {detail.status === 'draft' ? (
            confirmDelete ? (
              <Button
                type="submit"
                name="intent"
                value="delete"
                size="sm"
                variant="danger"
                disabled={pending}
              >
                Delete this draft for good
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setConfirmDelete(true);
                }}
              >
                Delete draft…
              </Button>
            )
          ) : null}
          {pending ? <output className="text-sm text-foreground-muted">Working…</output> : null}
          {dirty ? <span className="text-sm text-foreground-muted">Unsaved changes.</span> : null}
        </div>
      ) : (
        <p className="text-sm text-foreground-muted">
          Changing a document needs permission.cms.manage. This view is read-only.
        </p>
      )}
    </form>
  );
}

function TypedEditor({
  type,
  body,
  context,
  onChange,
}: {
  readonly type: CmsDocumentDetail['type'];
  readonly body: unknown;
  readonly context: EditorContext;
  readonly onChange: (body: unknown) => void;
}): React.JSX.Element {
  switch (type) {
    case 'page': {
      return <PageBodyEditor body={body as CmsPageBody} context={context} onChange={onChange} />;
    }
    case 'legal': {
      return (
        <LegalBodyEditor body={body as LegalDocumentBody} context={context} onChange={onChange} />
      );
    }
    case 'home_section': {
      return (
        <SectionBodyEditor
          body={body as CmsHomeSectionBody}
          context={context}
          onChange={onChange}
        />
      );
    }
    case 'nav_menu': {
      return <NavMenuEditor body={body as CmsNavMenuBody} context={context} onChange={onChange} />;
    }
    case 'announcement': {
      return (
        <AnnouncementEditor
          body={body as CmsAnnouncementBody}
          context={context}
          onChange={onChange}
        />
      );
    }
    case 'seo': {
      return <SeoBodyEditor body={body as CmsSeoBody} context={context} onChange={onChange} />;
    }
  }
}
