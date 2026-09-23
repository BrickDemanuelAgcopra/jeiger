'use server';

/**
 * The automated-detection console's two writes (`TS-3`, feature map §31 row 4,
 * §40 · P85e · TASK-085e).
 *
 * ## There are two, and neither of them acts on a person
 *
 * The screen these serve reads findings, measures detectors and versions the
 * weights one of them scores with. It cannot warn, remove, restrict, suspend or
 * ban — that is `AdminCasesController`'s, behind the case queue's own
 * permission, and `trust.actions.ts` is where this console's enforcement lives.
 * A decision route here would be a second door into enforcement with a
 * different guard, which is what the API's own header refuses to build.
 *
 * So the two are:
 *
 * - **saying a detector was wrong** (or right), which is the only thing that
 *   makes a threshold measurable at all — until somebody judges a finding, a
 *   detector's false-positive rate is `null` and no number is defensible;
 * - **writing and activating a model version**, which is the Deception
 *   Detector's seven weights. It is arithmetic rather than a prompt, so it is
 *   versioned in a table rather than in `ai_prompts`.
 *
 * ## `permission.case.manage`, and it is not the permission that opens the page
 *
 * The reads are `permission.case.read` — non-mutating, so the derived Read-only
 * Auditor holds it, and a console showing what a machine concluded about people
 * is near the top of the list of things an auditor should see. These two are
 * `permission.case.manage`: saying a detector was wrong, and changing the
 * weights that score everybody, are Trust & Safety's own.
 *
 * The screen therefore renders its controls only where the operator holds the
 * second key, and this is the check that makes that honest rather than
 * decorative — a forced submit gets a sentence, not a 403 from a fetch nobody
 * is watching.
 */

import { revalidatePath } from 'next/cache';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { DetectionVerdictSchema } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  DETECTIONS_PATH,
  detectionsHref,
  toDetector,
  toFiled,
  toVerdict,
  type DetectionFilters,
} from '@/lib/detections-console';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/**
 * ## Why every success here calls `revalidatePath` **and then** redirects
 *
 * Found by running this console in a browser, and it corrects a belief this
 * repository has been carrying since P83d.
 *
 * Neither half works alone. `revalidatePath` on its own refreshes nothing —
 * P83d's finding, and still true: the page is dynamic (`ƒ` in the build
 * output), so there is no cache entry to invalidate and the router keeps the
 * payload it already has. But `redirect()` on its own does nothing either
 * **when the destination is the page you are already on**, which is the case
 * for every action on a list screen: the router treats it as a navigation to a
 * segment it has cached and serves that cache.
 *
 * The first attempt here redirected and did not revalidate, and the e2e caught
 * it exactly: the verdict reached `detection_feedback`, and the tally beside it
 * went on reading "not judged" for the full ten-second timeout. Invalidating
 * the entry *and then* navigating to it is what forces the refetch.
 *
 * So P83d's rule is sharper than it was written: **a Server Action whose write
 * the current page must show needs the router cache expired as well as a
 * navigation** — and where the destination differs from the current URL (P52's
 * event form, P83d's `?decided=`), the navigation alone is enough because the
 * router has no entry for the new URL.
 *
 * The destination is rebuilt from the closed lists by {@link detectionsHref}
 * and never from a path the form supplied, so the redirect cannot be an open
 * one; the filters ride along as hidden fields only so the operator lands back
 * where they were looking rather than at the top of an unfiltered list.
 */
function backToConsole(form: FormData): never {
  revalidatePath(DETECTIONS_PATH);
  const filters: Partial<DetectionFilters> = {
    detector: toDetector(form.get('detector')),
    filed: toFiled(form.get('filed')),
    verdict: toVerdict(form.get('verdict')),
  };
  redirect(detectionsHref(filters) as Route);
}

/* ------------------------------------------------------------- feedback */

/**
 * Mark a finding right or wrong.
 *
 * Two verdicts and no "unsure", because the thing being measured is a rate: a
 * third value would be a row that counts in neither numerator nor denominator,
 * which is the same as no row and harder to explain.
 *
 * A note is optional and is for the next person tuning this threshold. It is
 * never rendered as HTML, and it is deliberately **not** `AdminReasonSchema`'s
 * ten-character floor — a reason is what an appeal is decided against, and
 * nobody appeals a tally.
 */
export async function markDetectionAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.case.manage');
  if (!guard.ok) return guard;

  const detectionId = String(form.get('detectionId') ?? '');
  if (detectionId.length === 0) return failure('That finding could not be identified.');

  /*
   * `mark` is the verdict field, not `verdict` — which is also the name of the
   * console's own filter, and a form carrying both would send two values under
   * one key. The filters are hidden fields on every form here so the redirect
   * can land back on the right page.
   */
  const parsed = z
    .object({
      verdict: DetectionVerdictSchema,
      note: z.string().trim().min(1).max(1000).optional(),
    })
    .safeParse({ verdict: form.get('mark'), note: text(form, 'note') });
  if (!parsed.success) return fromZod(parsed.error, 'That verdict could not be recorded.');

  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/trust/detections/${encodeURIComponent(detectionId)}/feedback`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That verdict could not be recorded.');
  }
  backToConsole(form);
}

/* -------------------------------------------------------- model versions */

/**
 * Write a new version of a detector's parameters.
 *
 * The body is parsed **by the API with the key's own schema** and a body that
 * does not parse is a 400 rather than a version nobody notices is broken. This
 * action therefore checks only that the text is JSON at all — restating the
 * seven weights and their bounds here would be a second copy of a rule that
 * already exists in `@jeiger/contracts`, and the two would drift the first time
 * a signal was added.
 *
 * Writing does not activate. Two steps, because a version is immutable once
 * written and a console that activated on save would give an operator no chance
 * to read back what they had typed before it started scoring people.
 */
export async function writeDetectionModelAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.case.manage');
  if (!guard.ok) return guard;

  const key = String(form.get('key') ?? '');
  if (key.length === 0) return failure('That detector could not be identified.');

  const raw = text(form, 'params');
  if (raw === undefined) return failure('Enter the parameters as JSON.');

  let params: unknown;
  try {
    params = JSON.parse(raw);
  } catch {
    return failure('That is not valid JSON.', {
      fieldErrors: [{ path: 'params', code: 'invalid_json', message: 'That is not valid JSON.' }],
    });
  }
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return failure('The parameters must be a JSON object.', {
      fieldErrors: [
        {
          path: 'params',
          code: 'invalid_shape',
          message: 'The parameters must be a JSON object.',
        },
      ],
    });
  }

  const notes = text(form, 'notes');
  const written = await writeModel(
    key,
    { params, ...(notes === undefined ? {} : { notes }) },
    guard.auth.token,
  );
  if (written !== undefined) return written;
  backToConsole(form);
}

/** Make a written version the one that scores. */
export async function activateDetectionModelAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.case.manage');
  if (!guard.ok) return guard;

  const id = String(form.get('versionId') ?? '');
  if (id.length === 0) return failure('That version could not be identified.');

  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/trust/detections/models/versions/${encodeURIComponent(id)}/activate`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That version could not be activated.');
  }
  backToConsole(form);
}

/** `undefined` on success — the caller then redirects. */
async function writeModel(
  key: string,
  body: { readonly params: unknown; readonly notes?: string },
  token: string,
): Promise<ActionResult<never> | undefined> {
  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/trust/detections/models/${encodeURIComponent(key)}/versions`,
      body,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return undefined;
  } catch (error) {
    return apiFailure(error, 'That version could not be written.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
