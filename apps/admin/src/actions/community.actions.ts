'use server';

/**
 * The only writes §40's community consoles have (P55 · TASK-055).
 *
 * Four of them, and each one existed as an API route before this task: a
 * group's approval decision, its status, its transfer (P42's, `GRP-1`) and a
 * cost-sharing scheme row (P45's, `CS-1`, `CS-2`). **The Events, Cost-Share
 * Proposals, Venue Bookings and RSVPs screens have none**, and that is the
 * design rather than an omission — §11's and §14's Super Admin columns ask for
 * *rules*, which are `config` rows and flags on their own consoles, and PDD
 * names no administrative transition on an event, a negotiation round, a venue
 * booking or an RSVP.
 *
 * ## Two different permissions, because they are two different decisions
 *
 * The group writes ask `permission.community.manage` — §38's Community Manager
 * key. The scheme editor asks `permission.config.edit`, because a scheme row is
 * a **product rule** like a `config` row and P45 gated it that way. A Community
 * Manager reads the proposals and cannot change what schemes exist; that is the
 * split, and `authorise` states it per action rather than the pages guessing.
 *
 * Neither is `permission.community.read`, which is what the screens are drawn
 * with. A console whose buttons and whose tables asked the same permission
 * would have made PRD §12 q220's answer pointless.
 */

import { revalidatePath } from 'next/cache';
import {
  CostShareSchemeAdminPatchSchema,
  GROUP_STATUSES,
  type CostShareScheme,
  type GroupStatus,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid('That is not a group id.');
const NoteSchema = z.string().trim().min(1).max(4_000);

export interface GroupWriteResult {
  readonly groupId: string;
  readonly status: GroupStatus | null;
}

const DecisionSchema = z
  .object({
    groupId: IdSchema,
    decision: z.enum(['approve', 'reject']),
    note: NoteSchema.optional(),
  })
  /*
   * The API says so too (`GroupDecisionDto`'s description), and it is worth
   * refusing here as well: a rejection with no reason is a decision the
   * organizer cannot answer, and finding that out as a 400 after the form has
   * been cleared is how a reviewer loses the note they typed.
   */
  .refine((value) => value.decision === 'approve' || value.note !== undefined, {
    path: ['note'],
    message: 'A rejection needs a reason the organizer can read.',
  });

/** Approve or reject a pending group — §10's approval queue. */
export async function decideGroupAction(
  _previous: ActionResult<GroupWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<GroupWriteResult>> {
  const guard = await authorise(form, 'permission.community.manage');
  if (!guard.ok) return guard;

  const note = form.get('note');
  const parsed = DecisionSchema.safeParse({
    groupId: form.get('groupId'),
    decision: form.get('decision'),
    ...(typeof note === 'string' && note.trim().length > 0 ? { note: note } : {}),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  try {
    const body = await apiFetch<{ status: GroupStatus }>({
      method: 'POST',
      path: `/admin/groups/${encodeURIComponent(parsed.data.groupId)}/decision`,
      body: {
        decision: parsed.data.decision,
        ...(parsed.data.note === undefined ? {} : { note: parsed.data.note }),
      },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateGroups(parsed.data.groupId);
    return success({ groupId: parsed.data.groupId, status: body.status });
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }
}

const StatusSchema = z.object({
  groupId: IdSchema,
  status: z.enum(GROUP_STATUSES),
  note: NoteSchema.optional(),
});

/**
 * Close, restore, suspend or delete a group.
 *
 * The same `canTransitionGroup` table the organizer's own routes run — an
 * administrator has more *reachable* transitions (only they leave `suspended`),
 * not a different machine. Which is why this sends the status and lets the API
 * refuse: a console that decided what was reachable would be a second copy of
 * the state machine.
 */
export async function setGroupStatusAction(
  _previous: ActionResult<GroupWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<GroupWriteResult>> {
  const guard = await authorise(form, 'permission.community.manage');
  if (!guard.ok) return guard;

  const note = form.get('note');
  const parsed = StatusSchema.safeParse({
    groupId: form.get('groupId'),
    status: form.get('status'),
    ...(typeof note === 'string' && note.trim().length > 0 ? { note } : {}),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That group could not be changed.');

  try {
    await apiFetch({
      method: 'PUT',
      path: `/admin/groups/${encodeURIComponent(parsed.data.groupId)}/status`,
      body: {
        status: parsed.data.status,
        ...(parsed.data.note === undefined ? {} : { note: parsed.data.note }),
      },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateGroups(parsed.data.groupId);
    return success({ groupId: parsed.data.groupId, status: parsed.data.status });
  } catch (error) {
    return apiFailure(error, 'That group could not be changed.');
  }
}

const TransferSchema = z.object({
  groupId: IdSchema,
  userId: z.uuid('That is not an account id.'),
});

/**
 * §10's "force transfer" — the recovery path for a group whose organizer has
 * gone. Moves the `group.primary_organizer` role as well as the column.
 */
export async function transferGroupAction(
  _previous: ActionResult<GroupWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<GroupWriteResult>> {
  const guard = await authorise(form, 'permission.community.manage');
  if (!guard.ok) return guard;

  const parsed = TransferSchema.safeParse({
    groupId: form.get('groupId'),
    userId: form.get('userId'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That group could not be transferred.');

  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/groups/${encodeURIComponent(parsed.data.groupId)}/transfer`,
      body: { userId: parsed.data.userId },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateGroups(parsed.data.groupId);
    return success({ groupId: parsed.data.groupId, status: null });
  } catch (error) {
    return apiFailure(error, 'That group could not be transferred.');
  }
}

export interface SchemeWriteResult {
  readonly schemeId: string;
  readonly code: CostShareScheme;
  readonly enabled: boolean;
}

/**
 * Enable, relabel, reorder, narrow to regions or gate a cost-sharing scheme
 * (feature map §12's "scheme catalog CRUD", "RPS toggle per region/plan").
 *
 * **This is the write P55's acceptance criterion runs through.** Disabling a
 * row here changes what `GET /events/:eventId/cost-share/schemes` offers an
 * organizer on `/events/new`, because `SchemeCatalogService.offered` reads the
 * same row — there is no second catalogue and no client-side default.
 *
 * `enabledRegions` is a **region list**, not a country in code: an empty list
 * offers the scheme everywhere and a non-empty one is matched against the
 * country the server established for the caller. `featureKey` is a
 * **capability**, never a plan (ADR-053 §2) — which plans carry
 * `rps.challenge` is the entitlement matrix, on its own console.
 */
export async function updateSchemeAction(
  _previous: ActionResult<SchemeWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<SchemeWriteResult>> {
  const guard = await authorise(form, 'permission.config.edit');
  if (!guard.ok) return guard;

  const schemeId = z.uuid().safeParse(form.get('schemeId'));
  if (!schemeId.success) return failure('That is not a scheme id.');

  const regions = readRegions(form.get('enabledRegions'));
  if (regions === undefined) {
    return failure('Regions must be a comma-separated list of two-letter country codes.', {
      fieldErrors: [
        { path: 'enabledRegions', code: 'invalid', message: 'Use codes like GB, DE, US.' },
      ],
      code: 'validation_failed',
    });
  }

  const featureKey = String(form.get('featureKey') ?? '').trim();
  const patch = CostShareSchemeAdminPatchSchema.safeParse({
    label: String(form.get('label') ?? '').trim(),
    // An unchecked checkbox sends nothing at all, which is what makes this the
    // one field that cannot be read with a `?? previous` fallback.
    enabled: form.get('enabled') === 'on',
    enabledRegions: regions,
    position: Number(form.get('position') ?? 0),
    // Empty means "no capability": the scheme is offered to anyone the region
    // list allows. `null` is how the API says that, and '' is how a form does.
    featureKey: featureKey.length === 0 ? null : featureKey,
  });
  if (!patch.success) return fromZod(patch.error, 'That scheme could not be saved.');

  try {
    const body = await apiFetch<{ code: CostShareScheme; enabled: boolean }>({
      method: 'PATCH',
      path: `/admin/cost-share/schemes/${encodeURIComponent(schemeId.data)}`,
      body: patch.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    // Read-your-writes: an operator who disables a scheme and still sees it
    // ticked will click it again.
    revalidatePath('/events/cost-share-proposals');
    return success({ schemeId: schemeId.data, code: body.code, enabled: body.enabled });
  } catch (error) {
    return apiFailure(error, 'That scheme could not be saved.');
  }
}

/**
 * A comma- or space-separated country list, upper-cased; `undefined` when
 * something in it is not a country code.
 *
 * Empty is a real answer — "offered everywhere" — and is therefore `[]` rather
 * than a refusal.
 */
function readRegions(raw: FormDataEntryValue | null): string[] | undefined {
  const text = String(raw ?? '').trim();
  if (text.length === 0) return [];
  const parts = text
    .split(/[\s,]+/u)
    .filter((part) => part.length > 0)
    .map((part) => part.toUpperCase());
  return parts.every((part) => /^[A-Z]{2}$/u.test(part)) ? parts : undefined;
}

function revalidateGroups(groupId: string): void {
  revalidatePath('/groups/all');
  revalidatePath('/groups/pending-approval');
  revalidatePath('/groups/private');
  revalidatePath(`/groups/all/${groupId}`);
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
