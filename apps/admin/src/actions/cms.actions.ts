'use server';

/**
 * The CMS consoles' writes (P90c · `CMS-1`; ADR-116).
 *
 * | Action | Route |
 * | --- | --- |
 * | `createCmsDocumentAction` | `POST /admin/cms/documents` |
 * | `cmsDocumentAction` · `save` | `PUT /admin/cms/documents/:id/draft` |
 * | `cmsDocumentAction` · `publish` | the `PUT` when the editor holds unsaved changes, then `POST …/:id/publish` |
 * | `cmsDocumentAction` · `unpublish` | `POST …/:id/unpublish` |
 * | `cmsDocumentAction` · `restore` | `POST …/:id/revisions/:version/restore` |
 * | `cmsDocumentAction` · `delete` | `DELETE …/:id` |
 *
 * Every one asks `permission.cms.manage`, which is what those routes ask —
 * never `permission.cms.read`, which the pages are drawn with, so a Read-only
 * Auditor sees every screen and no control on it.
 *
 * ## The body travels as JSON, and is checked twice
 *
 * A document's body is a tree — locales, blocks, menu items with visibility
 * rules — that no flat form could carry, so the editor holds it in state and
 * posts it whole in one hidden field. The action parses it with the same
 * contracts schema the API applies (`CMS_BODY_SCHEMAS`), so a mistake is
 * reported against the editor's own rows before a request is made; the API
 * validates again, and its 422 `details.fieldErrors` (`draft.items.2.labels`)
 * and a publish's `missing_default_locale` (`items.2.labels`) are both
 * reduced to the body's own paths (`cmsBodyPath`) for the same rows.
 *
 * ## Publish sends what is on screen
 *
 * A publish freezes the **saved** draft. An editor who changed something and
 * pressed Publish means "publish this", so unsaved changes are saved first;
 * when the save lands and the publish is refused, the message says the draft
 * was kept.
 *
 * ## Every success navigates
 *
 * Each write changes what the page draws (a status, a revision, a control),
 * and a redirect back to the URL the page is already on does nothing without
 * `revalidatePath` beside it (P85e) — so both, with a closed-list outcome the
 * page reads back.
 */

import {
  CmsDocumentDetailSchema,
  CmsDocumentKindSchema,
  CatalogLocaleSchema,
  CMS_KEY_SCHEMAS,
  detailFieldErrorsOf,
  type CmsDocumentKind,
  type FieldError,
} from '@jeiger/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  CMS_INTENTS,
  CMS_MANAGE,
  cmsBodyPath,
  cmsConsoleAt,
  cmsDocumentPath,
  cmsStarterBody,
  cmsStarterNeedsTitle,
  cmsValidateBody,
  type CmsConsole,
  type CmsOutcome,
} from '@/lib/cms-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const ROUTE = '/admin/cms/documents';

type Result = ActionResult<never>;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function consoleOf(form: FormData): CmsConsole | undefined {
  return cmsConsoleAt(text(form, 'console'));
}

/* ------------------------------------------------------------------ create */

/** Where a create's API field names land on the "new" form. */
function createFieldPath(field: string): string {
  if (field === 'key') return 'key';
  const body = cmsBodyPath(field);
  if (body === 'kind') return 'kind';
  if (/^locales\.[^.]+\.title$/u.test(body)) return 'title';
  if (/^locales\.[^.]+\.body$/u.test(body)) return 'message';
  if (body.startsWith('locales')) return 'locale';
  return body;
}

export async function createCmsDocumentAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, CMS_MANAGE);
  if (!guard.ok) return guard;

  const entry = consoleOf(form);
  if (entry === undefined) return failure('That console could not be identified.');

  const errors: FieldError[] = [];
  const key = CMS_KEY_SCHEMAS[entry.type].safeParse(text(form, 'key'));
  if (!key.success) {
    errors.push({ path: 'key', code: 'invalid', message: key.error.issues[0]?.message ?? '' });
  } else if (entry.fixedKeys !== undefined && !entry.fixedKeys.includes(key.data)) {
    errors.push({ path: 'key', code: 'invalid', message: 'Choose one of the listed keys.' });
  }

  let kind: CmsDocumentKind | undefined;
  if (entry.kinds !== undefined) {
    const parsedKind = CmsDocumentKindSchema.safeParse(text(form, 'kind'));
    if (!parsedKind.success || !entry.kinds.includes(parsedKind.data)) {
      errors.push({ path: 'kind', code: 'invalid', message: 'Choose a kind this screen holds.' });
    } else {
      kind = parsedKind.data;
    }
  }

  const locale = CatalogLocaleSchema.safeParse(text(form, 'locale'));
  if (!locale.success) {
    errors.push({ path: 'locale', code: 'invalid', message: 'Expected a language tag, like en.' });
  }
  const title = text(form, 'title');
  if (cmsStarterNeedsTitle(entry.type) && title.length === 0) {
    errors.push({ path: 'title', code: 'required', message: 'Give it a title.' });
  }
  const message = text(form, 'message');
  if (entry.type === 'announcement' && message.length === 0) {
    errors.push({ path: 'message', code: 'required', message: 'Write the announcement.' });
  }
  if (errors.length > 0 || !key.success || !locale.success) {
    return failure('Some of that needs another look.', {
      fieldErrors: errors,
      code: 'validation_failed',
    });
  }

  let id: string;
  try {
    const created = CmsDocumentDetailSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: ROUTE,
        body: {
          type: entry.type,
          key: key.data,
          draft: cmsStarterBody(entry.type, {
            kind,
            locale: locale.data,
            title,
            message,
          }),
        },
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    id = created.id;
  } catch (error) {
    return apiFailure(error, 'The draft could not be created.', createFieldPath);
  }

  revalidatePath(entry.path);
  redirect(done(cmsDocumentPath(entry, id), 'created'));
}

/* -------------------------------------------------------------- one document */

const IntentSchema = z.enum(CMS_INTENTS);

export async function cmsDocumentAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, CMS_MANAGE);
  if (!guard.ok) return guard;

  const entry = consoleOf(form);
  const id = z.uuid().safeParse(text(form, 'documentId'));
  const intent = IntentSchema.safeParse(text(form, 'intent'));
  if (entry === undefined || !id.success || !intent.success) {
    return failure('That change could not be read.');
  }
  const path = cmsDocumentPath(entry, id.data);
  const call = async (method: 'POST' | 'PUT' | 'DELETE', suffix: string, body?: unknown) =>
    apiFetch({
      method,
      path: `${ROUTE}/${id.data}${suffix}`,
      ...(body === undefined ? {} : { body }),
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

  switch (intent.data) {
    case 'save':
    case 'publish': {
      const dirty = text(form, 'dirty') === '1';
      if (intent.data === 'save' || dirty) {
        const draft = readDraft(form, entry);
        if (!draft.ok) return draft.failure;
        try {
          await call('PUT', '/draft', { draft: draft.body });
        } catch (error) {
          return apiFailure(error, 'The draft could not be saved.', cmsBodyPath);
        }
      }
      if (intent.data === 'publish') {
        try {
          await call('POST', '/publish', {});
        } catch (error) {
          const refused = apiFailure(error, 'The draft could not be published.', cmsBodyPath);
          if (!dirty || refused.ok) return refused;
          revalidatePath(path);
          return failure(
            `Your changes were saved as the draft, but not published: ${refused.message}`,
            {
              fieldErrors: refused.fieldErrors,
              ...(refused.code === undefined ? {} : { code: refused.code }),
            },
          );
        }
      }
      break;
    }
    case 'unpublish': {
      try {
        await call('POST', '/unpublish', {});
      } catch (error) {
        return apiFailure(error, 'The document could not be taken down.', cmsBodyPath);
      }
      break;
    }
    case 'restore': {
      const version = z.coerce.number().int().positive().safeParse(text(form, 'version'));
      if (!version.success) return failure('That revision could not be identified.');
      try {
        await call('POST', `/revisions/${String(version.data)}/restore`, {});
      } catch (error) {
        return apiFailure(error, 'The revision could not be restored.', cmsBodyPath);
      }
      break;
    }
    case 'delete': {
      try {
        await call('DELETE', '');
      } catch (error) {
        return apiFailure(error, 'The draft could not be deleted.', cmsBodyPath);
      }
      revalidatePath(entry.path);
      redirect(done(entry.path, 'deleted'));
    }
  }

  revalidatePath(path);
  revalidatePath(entry.path);
  redirect(done(path, OUTCOME_OF[intent.data]));
}

const OUTCOME_OF = {
  save: 'saved',
  publish: 'published',
  unpublish: 'unpublished',
  restore: 'restored',
  delete: 'deleted',
} as const satisfies Record<z.infer<typeof IntentSchema>, CmsOutcome>;

function readDraft(
  form: FormData,
  entry: CmsConsole,
):
  { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly failure: Result } {
  let raw: unknown;
  try {
    raw = JSON.parse(text(form, 'draft')) as unknown;
  } catch {
    return { ok: false, failure: failure('The draft could not be read.') };
  }
  const checked = cmsValidateBody(entry.type, raw);
  if (!checked.ok) {
    return {
      ok: false,
      failure: failure('The draft could not be saved as written. The fields below say why.', {
        fieldErrors: checked.errors,
        code: 'validation_failed',
      }),
    };
  }
  return { ok: true, body: checked.body };
}

function done(path: string, outcome: CmsOutcome): string {
  return `${path}?done=${outcome}`;
}

/**
 * The API's own message, with both kinds of field error — the envelope's
 * (a DTO refusal) and the module's under `details` (P88d) — renamed onto the
 * form's own paths.
 */
function apiFailure(error: unknown, fallback: string, rename: (field: string) => string): Result {
  if (!(error instanceof ApiError)) return failure(fallback);
  const fieldErrors = [...error.fieldErrors, ...detailFieldErrorsOf(error.envelope.details)].map(
    (fieldError) => ({
      path: rename(fieldError.path),
      code: fieldError.code,
      message: fieldError.message,
    }),
  );
  return failure(error.envelope.message, { fieldErrors, code: error.code });
}
