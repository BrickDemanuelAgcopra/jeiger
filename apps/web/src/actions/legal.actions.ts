'use server';

/**
 * Accept the current version of a legal document (P90b · `CMS-1`; ADR-116 §5,
 * PRD §12 q728) — the "legal acceptance recorded" half of P90's acceptance.
 *
 * P28's four steps: same-origin + CSRF, the session, the shape, then the API.
 * `POST /me/legal/acceptances` is idempotent by construction (one row per
 * account, kind and version), so it takes no idempotency key.
 *
 * ## The version is the one the person was shown
 *
 * The form carries the version the prompt drew, and the API accepts only the
 * **current** one. If an editor published again between the two, the answer is
 * `409 version_not_current` and the person is told to read the new text rather
 * than being recorded as agreeing to a version they never saw.
 *
 * ## Success re-reads the page they are on
 *
 * The prompt lives in the layout, on whatever page the person was reading, so
 * the write is shown where the form already is: `refresh()` re-reads
 * `GET /me/legal` and the prompt is gone (P88e's same-page rule).
 */

import { refresh } from 'next/cache';
import { getLocale } from 'next-intl/server';
import { z } from 'zod';
import { LegalAcceptanceSchema, LegalDocumentKindSchema } from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { LEGAL_ACCEPT_FIELDS } from '@/lib/cms-view';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

const AcceptFormSchema = z.object({
  kind: LegalDocumentKindSchema,
  version: z.coerce.number().int().positive(),
});

export async function acceptLegalDocument(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });

  const parsed = AcceptFormSchema.safeParse({
    kind: form.get(LEGAL_ACCEPT_FIELDS.kind),
    version: form.get(LEGAL_ACCEPT_FIELDS.version),
  });
  if (!parsed.success) return failure('That could not be recorded. Reload the page and try again.');

  try {
    LegalAcceptanceSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/legal/acceptances',
        body: { ...parsed.data, locale: await getLocale(), platform: 'web' },
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return failure(
        'A newer version was published since this page loaded. Reload the page to read it.',
        { code: error.code },
      );
    }
    return failure(
      'That could not be recorded. Please try again.',
      error instanceof ApiError ? { code: error.code } : {},
    );
  }

  refresh();
  return success(null);
}
