'use server';

/**
 * Save, change, count and delete a group's or a Pro Network's saved segments
 * (P100k · TASK-100k over P100e's `/broadcast-segments`; `NET-1`'s "member
 * segmentation & campaigns", feature map §27 row 3; ADR-140).
 *
 * The subject is the form's `groupId` **or** `networkId`, by the exactly-one
 * rule (`segmentSubjectOf`), authorised by that subject's own guard on
 * `permission.group.broadcast` — the key the API's `mayBroadcast` asks for
 * every segment route, so the people who may define an audience are the
 * people who may send to it. The API re-asks it, the `broadcast_segments`
 * flag (save, change, count), the cap and each rule's owner.
 *
 * The rules are built from the boxes by `rulesOfDraft` — the contracts'
 * `SegmentRuleSchema`, rule by rule — so a box the API would refuse is refused
 * here first, beside its rule; the API's own refusals at a position
 * (`rules.1.groupIds`) are moved to the same place (`fieldErrorsByKind`).
 *
 * A change or a delete reads the segment first and refuses one that is not the
 * form's subject's: the API would authorise it at **its** subject, and the
 * page the action returns to would be the wrong one.
 */

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  SegmentCountSchema,
  SegmentViewSchema,
  broadcastFieldErrorsOf,
  type SegmentCount,
  type SegmentRule,
  type SegmentView,
} from '@jeiger/contracts';

import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { authoriseGroup, authoriseNetwork } from '@/actions/guard';
import { broadcastsPath, type ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import {
  SEGMENT_DONE_PARAM,
  SEGMENT_FIELDS,
  draftOfForm,
  fieldErrorsByKind,
  rulesOfDraft,
  segmentNameOf,
  segmentSubjectOf,
  segmentsPath,
  type SegmentDone,
} from '@/lib/segment-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const BASE = '/broadcast-segments';

async function authoriseSubject(
  form: FormData,
): Promise<
  | { readonly ok: true; readonly token: string; readonly subject: ConsoleBroadcastSubject }
  | ActionFailure
> {
  const subject = segmentSubjectOf(form);
  if (subject === undefined) return failure('Whose segments these are could not be identified.');
  const allowed =
    subject.type === 'group'
      ? await authoriseGroup(form, subject.id, 'permission.group.broadcast')
      : await authoriseNetwork(form, subject.id, 'permission.group.broadcast');
  return allowed.ok ? { ok: true, token: allowed.token, subject } : allowed;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** A refusal with its reason as the code and its rule errors on their fieldsets. */
function fromApi(
  error: unknown,
  rules: readonly SegmentRule[],
  fallback: string,
): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message || fallback, {
    fieldErrors: fieldErrorsByKind(rules, [
      ...error.fieldErrors,
      ...broadcastFieldErrorsOf(error.envelope.details),
    ]),
    code: error.denyReason ?? error.code,
  });
}

async function call<T>(
  token: string,
  request: { readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; readonly path: string },
  body?: unknown,
): Promise<T> {
  return apiFetch<T>({
    method: request.method,
    path: request.path,
    ...(body === undefined ? {} : { body }),
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

/** The segment named in the form, if it is this subject's. */
async function ownSegment(
  token: string,
  subject: ConsoleBroadcastSubject,
  segmentId: string,
): Promise<SegmentView | undefined> {
  try {
    const view = SegmentViewSchema.parse(
      await call<unknown>(token, {
        method: 'GET',
        path: `${BASE}/${encodeURIComponent(segmentId)}`,
      }),
    );
    return view.subjectType === subject.type && view.subjectId === subject.id ? view : undefined;
  } catch {
    return undefined;
  }
}

function done(subject: ConsoleBroadcastSubject, what: SegmentDone): never {
  const href = segmentsPath(subject);
  revalidatePath(href, 'layout');
  revalidatePath(broadcastsPath(subject));
  redirect(`${href}?${SEGMENT_DONE_PARAM}=${what}`);
}

/**
 * The builder's live count: how many of the subject's members the boxes as
 * they stand match now. Nothing is saved.
 */
export async function countSegmentDraftAction(form: FormData): Promise<ActionResult<SegmentCount>> {
  const allowed = await authoriseSubject(form);
  if (!allowed.ok) return allowed;
  const { token, subject } = allowed;

  const rules = rulesOfDraft(subject.type, draftOfForm(form));
  if (!rules.ok)
    return failure('Finish the rules to see a count.', { fieldErrors: rules.fieldErrors });

  try {
    return success(
      SegmentCountSchema.parse(
        await call<unknown>(
          token,
          { method: 'POST', path: `${BASE}/count` },
          { subjectType: subject.type, subjectId: subject.id, rules: rules.rules },
        ),
      ),
    );
  } catch (error) {
    return fromApi(error, rules.rules, 'The segment could not be counted.');
  }
}

/** Save a new segment, or rename and re-rule the one in `segmentId`. */
export async function saveSegmentAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const allowed = await authoriseSubject(form);
  if (!allowed.ok) return allowed;
  const { token, subject } = allowed;

  const name = segmentNameOf(form);
  const rules = rulesOfDraft(subject.type, draftOfForm(form));
  const fieldErrors = [...(name.ok ? [] : [name.error]), ...(rules.ok ? [] : rules.fieldErrors)];
  if (!name.ok || !rules.ok) {
    return failure('Check the segment before saving it.', { fieldErrors });
  }

  const segmentId = text(form, SEGMENT_FIELDS.segmentId);
  try {
    if (segmentId.length === 0) {
      await call<unknown>(
        token,
        { method: 'POST', path: BASE },
        { subjectType: subject.type, subjectId: subject.id, name: name.name, rules: rules.rules },
      );
    } else {
      if ((await ownSegment(token, subject, segmentId)) === undefined) {
        return failure('There is no such segment here.', { code: 'not_found' });
      }
      await call<unknown>(
        token,
        { method: 'PATCH', path: `${BASE}/${encodeURIComponent(segmentId)}` },
        { name: name.name, rules: rules.rules },
      );
    }
  } catch (error) {
    return fromApi(error, rules.rules, 'The segment could not be saved.');
  }
  done(subject, 'saved');
}

/** Delete a segment, once the confirmation is ticked. Not behind the flag. */
export async function deleteSegmentAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const allowed = await authoriseSubject(form);
  if (!allowed.ok) return allowed;
  const { token, subject } = allowed;

  if (form.get(SEGMENT_FIELDS.confirm) === null) {
    return failure('Tick the box to confirm.', {
      fieldErrors: [
        { path: SEGMENT_FIELDS.confirm, code: 'required', message: 'Tick the box to confirm.' },
      ],
    });
  }
  const segmentId = text(form, SEGMENT_FIELDS.segmentId);
  if ((await ownSegment(token, subject, segmentId)) === undefined) {
    return failure('There is no such segment here.', { code: 'not_found' });
  }
  try {
    await call<unknown>(token, {
      method: 'DELETE',
      path: `${BASE}/${encodeURIComponent(segmentId)}`,
    });
  } catch (error) {
    return fromApi(error, [], 'The segment could not be deleted.');
  }
  done(subject, 'deleted');
}

/** The composer's count for a picked segment — its subject's members it matches now. */
export async function countSavedSegmentAction(form: FormData): Promise<ActionResult<SegmentCount>> {
  const allowed = await authoriseSubject(form);
  if (!allowed.ok) return allowed;
  const { token, subject } = allowed;

  const segmentId = text(form, SEGMENT_FIELDS.segmentId);
  if ((await ownSegment(token, subject, segmentId)) === undefined) {
    return failure('There is no such segment here.', { code: 'not_found' });
  }
  try {
    return success(
      SegmentCountSchema.parse(
        await call<unknown>(token, {
          method: 'GET',
          path: `${BASE}/${encodeURIComponent(segmentId)}/count`,
        }),
      ),
    );
  } catch (error) {
    return fromApi(error, [], 'The segment could not be counted.');
  }
}
