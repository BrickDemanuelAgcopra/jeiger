'use server';

/**
 * Events ▸ Tournament Rulesets' and ▸ Tournaments' writes (TASK-244f ·
 * `TRN-1`, `TRN-2`, `TRN-5`; PDD §8.14). The API audits each one in the
 * transaction that makes it.
 *
 * - **Rulesets** — create a draft, edit a draft, publish, retire, make the next
 *   version — ask `permission.tournament.rulesets`. The settings boxes are
 *   drawn from the sport's schema and read back by `settingsFromForm`, then
 *   parsed with that same schema before any request, so most refusals land on
 *   their box; the API parses again and its `details.path` lands the same way.
 * - **A tournament's offline-fee bill** is waived with a reason under
 *   `permission.finance.manage` (TASK-244h). Nothing else about a tournament is
 *   written here: running and cancelling one are its organizer's (PDD §8.14
 *   "Read every tournament").
 *
 * A create, a move and a waiver change which controls the page draws, so they
 * `redirect()` with a closed-list outcome (`?done=`); a draft's edit stays on
 * the page (`revalidatePath` + `refresh()`) and keeps its boxes.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  IdSchema,
  RULESET_SPORTS,
  TournamentRulesetViewSchema,
  type FieldError,
  type TournamentSport,
} from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  OUTCOME_OF_RULESET_MOVE,
  RULESETS_PATH,
  TOURNAMENTS_PATH,
  TOURNAMENT_PERMISSIONS,
  rulesetMoveOf,
  rulesetPath,
  settingsErrorPath,
  settingsFieldErrors,
  settingsFieldsFor,
  settingsFromForm,
  settingsSchemaFor,
  tournamentPath,
  type SettingsField,
  type TournamentOutcome,
} from '@/lib/tournament-consoles';

export interface TournamentSaved {
  readonly id: string;
}

type Previous = ActionResult<TournamentSaved> | undefined;
type Result = Promise<ActionResult<TournamentSaved>>;

const KEY_PATTERN = /^[a-z0-9_]{2,64}$/u;

const BOX_SENTENCES = {
  sport: 'Choose a sport that has a ruleset schema.',
  key: 'Lower-case letters, digits and underscores, 2 to 64 — e.g. pickleball_local_rally.',
  name: 'A name of 1 to 120 characters.',
  reason: 'Say why, in 1 to 500 characters.',
} as const;

/** Create a draft: version 1 of a new key, or the next version of an existing one. */
export async function createRulesetAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, TOURNAMENT_PERMISSIONS.rulesets);
  if (!guard.ok) return guard;

  const sportText = text(form, 'sport');
  const sport = RULESET_SPORTS.find((candidate) => candidate === sportText);
  const key = text(form, 'key');
  const name = text(form, 'name');
  const boxes: FieldError[] = [
    ...(sport === undefined ? [box('sport')] : []),
    ...(KEY_PATTERN.test(key) ? [] : [box('key')]),
    ...(name.length >= 1 && name.length <= 120 ? [] : [box('name')]),
  ];
  const fields = sport === undefined ? [] : settingsFieldsFor(sport);
  const settings = checkedSettings(sport, fields, form);
  if (boxes.length > 0 || !settings.ok) {
    return failure('That ruleset could not be created.', {
      fieldErrors: [...boxes, ...(settings.ok ? [] : settings.errors)],
      code: 'validation_failed',
    });
  }

  let created: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/tournament-rulesets',
      body: { sport, key, name, settings: settings.value },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const view = TournamentRulesetViewSchema.safeParse(answer);
    if (!view.success) {
      revalidatePath(RULESETS_PATH);
      return failure('The draft was created, but its answer could not be read. Reload the list.');
    }
    created = view.data.id;
  } catch (error) {
    return apiFailure(error, fields, 'That ruleset could not be created.');
  }
  revalidatePath(RULESETS_PATH);
  redirect(href(rulesetPath(created), 'created'));
}

/** Edit a draft's name and settings; the page stays where it is. */
export async function updateRulesetAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, TOURNAMENT_PERMISSIONS.rulesets);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('rulesetId'));
  if (!id.success) return failure('That ruleset could not be identified.');

  // The sport decides which schema the boxes are read with: the API's, never a field the form sent.
  let sport: TournamentSport;
  try {
    const current = TournamentRulesetViewSchema.safeParse(
      await apiFetch<unknown>({
        path: `/admin/tournament-rulesets/${encodeURIComponent(id.data)}`,
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    if (!current.success) return failure('That ruleset could not be read. Reload the page.');
    sport = current.data.sport;
  } catch (error) {
    return apiFailure(error, [], 'That ruleset could not be read.');
  }

  const name = text(form, 'name');
  const fields = settingsFieldsFor(sport);
  const settings = checkedSettings(sport, fields, form);
  const boxes = name.length >= 1 && name.length <= 120 ? [] : [box('name')];
  if (boxes.length > 0 || !settings.ok) {
    return failure('Those changes could not be saved.', {
      fieldErrors: [...boxes, ...(settings.ok ? [] : settings.errors)],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `/admin/tournament-rulesets/${encodeURIComponent(id.data)}`,
      body: { name, settings: settings.value },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, fields, 'Those changes could not be saved.');
  }
  revalidatePath(rulesetPath(id.data));
  revalidatePath(RULESETS_PATH);
  refresh();
  return success({ id: id.data });
}

/** Publish, retire or make the next version — the pressed button is the move. */
export async function moveRulesetAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, TOURNAMENT_PERMISSIONS.rulesets);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('rulesetId'));
  const move = rulesetMoveOf(form.get('move'));
  if (!id.success || move === undefined) return failure('That is not a change this page can make.');

  const segment = move === 'version' ? 'versions' : move;
  let landing: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/tournament-rulesets/${encodeURIComponent(id.data)}/${segment}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const view = TournamentRulesetViewSchema.safeParse(answer);
    landing = move === 'version' && view.success ? view.data.id : id.data;
    if (move === 'version' && !view.success) {
      revalidatePath(RULESETS_PATH);
      return failure(
        'The new version was made, but its answer could not be read. Reload the list.',
      );
    }
  } catch (error) {
    return apiFailure(error, [], 'The ruleset could not be changed.');
  }
  revalidatePath(RULESETS_PATH);
  revalidatePath(rulesetPath(id.data));
  redirect(href(rulesetPath(landing), OUTCOME_OF_RULESET_MOVE[move]));
}

/** Waive a pending or failed offline-fee bill, with the reason the audit keeps. */
export async function waiveFeeBillAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, TOURNAMENT_PERMISSIONS.feeBillWaive);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('tournamentId'));
  if (!id.success) return failure('That tournament could not be identified.');
  const reason = text(form, 'reason');
  if (reason.length < 1 || reason.length > 500) {
    return failure('To waive a bill, say why.', {
      fieldErrors: [box('reason')],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/tournaments/${encodeURIComponent(id.data)}/fee-bill/waive`,
      body: { reason },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, [], 'The bill could not be waived.');
  }
  revalidatePath(TOURNAMENTS_PATH);
  redirect(href(tournamentPath(id.data), 'waived'));
}

/**
 * Cancel somebody else's tournament (PRD §12 q1371), with the reason the audit
 * keeps. The API refunds every paid share and tells the players.
 */
export async function cancelTournamentAction(_previous: Previous, form: FormData): Result {
  const guard = await authorise(form, TOURNAMENT_PERMISSIONS.cancel);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('tournamentId'));
  if (!id.success) return failure('That tournament could not be identified.');
  const reason = text(form, 'reason');
  if (reason.length < 1 || reason.length > 500) {
    return failure('To cancel a tournament, say why.', {
      fieldErrors: [box('reason')],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/tournaments/${encodeURIComponent(id.data)}/cancel`,
      body: { reason },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, [], 'The tournament could not be cancelled.');
  }
  revalidatePath(TOURNAMENTS_PATH);
  redirect(href(tournamentPath(id.data), 'cancelled'));
}

/* ------------------------------------------------------------------ helpers */

type Checked =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly errors: FieldError[] };

/** The boxes read by the sport's schema, refused per field before any request. */
function checkedSettings(
  sport: TournamentSport | undefined,
  fields: readonly SettingsField[],
  form: FormData,
): Checked {
  if (sport === undefined) return { ok: false, errors: [] };
  const schema = settingsSchemaFor(sport);
  if (schema === undefined) return { ok: false, errors: [box('sport')] };
  const parsed = schema.safeParse(settingsFromForm(fields, form));
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, errors: settingsFieldErrors(fields, parsed.error) };
}

function box(path: keyof typeof BOX_SENTENCES): FieldError {
  return { path, code: 'invalid', message: BOX_SENTENCES[path] };
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function href(path: string, outcome: TournamentOutcome): Route {
  return `${path}?done=${outcome}` as Route;
}

/**
 * An API refusal. A settings refusal carries `details.path` (relative to the
 * settings) and `details.issue`; it lands on that field. A 5xx reaches this
 * console with its message stripped (q680), so it is worded by its status.
 */
function apiFailure(
  error: unknown,
  fields: readonly SettingsField[],
  fallback: string,
): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  if (error.status >= 500) {
    return failure(
      `${fallback} The API could not do it just now (${error.status}); nothing was stored.`,
      { code: error.code },
    );
  }
  const details = error.envelope.details ?? {};
  const path = details['path'];
  const issue = details['issue'];
  const placed: FieldError[] =
    typeof path === 'string' && path.length > 0
      ? [
          {
            path: settingsErrorPath(fields, path),
            code: 'invalid',
            message: typeof issue === 'string' ? issue : error.envelope.message,
          },
        ]
      : [];
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...placed],
    code: error.code,
  });
}
