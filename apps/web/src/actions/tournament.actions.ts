'use server';

/**
 * Tournaments — the organizer console and a player's entry (TASK-244e · `TRN-1`,
 * `TRN-9`; feature map §14a; PDD §8.14). Every route and gate is the API's
 * (`modules/tournament/README.md`):
 *
 * | action | API route | gate on the API |
 * |---|---|---|
 * | `createTournament` | `POST /tournaments` | `@Requires('tournament.create')` |
 * | `saveTournamentDraft` | `PATCH /tournaments/:id` | `@Requires('tournament.create')`, drafts only |
 * | `saveDivision` | `POST …/divisions`, `PATCH …/divisions/:divisionId` | `@Requires('tournament.create')`, drafts only; a fee asks `tournament.paid_entry` |
 * | `moveTournament` | `POST …/publish`, `…/registration/{open,close}`, `…/draw` | `tournaments.per_month` (publish); the completion grant (the rest) |
 * | `cancelTournament` | `POST …/cancel` | ownership |
 * | `setEntrySeed` | `PUT …/entries/:entryId/seed` | the completion grant |
 * | `addTournamentStaff`, `removeTournamentStaff` | `POST …/staff`, `DELETE …/staff/:userId` | the completion grant |
 * | `registerEntry` | `POST …/divisions/:divisionId/entries` | flags in the player's context; `Idempotency-Key` |
 * | `answerEntry` | `POST …/entries/:entryId/{partner/accept,partner/decline,offer/accept,withdraw}` | flags; the entry's members |
 * | `inviteRosterMember` | `POST …/entries/:entryId/roster` | the captain, the organizer or a director; `Idempotency-Key` (TASK-246) |
 * | `moveRoster` | `POST …/entries/:entryId/roster/{accept,decline}`, `DELETE …/roster/:userId` | the invitee; the captain, the organizer or a director, or the member leaving (TASK-246) |
 * | `removeDivision` | `DELETE …/divisions/:divisionId` | `@Requires('tournament.create')`; a draft, or no place held (TASK-244i) |
 * | `claimTournamentInvitation` | `POST …/invitations/claim` | the emailed token and the session; `Idempotency-Key` (TASK-244i) |
 * | `checkoutTournamentShare` | `POST …/entries/:entryId/checkout` | the caller's share, or as captain a partner's; `Idempotency-Key` |
 * | `markOfflineShare` | `POST …/payments/:paymentId/{mark-paid,mark-refunded}` | organizer or director; `reference`; `Idempotency-Key` |
 * | `payTournamentFeeBill` | `POST /me/tournament-fee-bills/:billId/pay` | the session; `Idempotency-Key` |
 * | `scoreMatch` | `POST …/matches/:matchId/{report,ruling,correction}` | a player of the match or staff (report); the organizer or a director (ruling, correction); `Idempotency-Key` |
 * | `answerMatch` | `POST …/matches/:matchId/{confirm,dispute,correction/uphold,correction/reject}` | the side that did not report; the organizer or a director; `Idempotency-Key` |
 * | `scheduleMatch` | `PUT …/matches/:matchId/schedule` | the organizer or a director |
 * | `runMatch` | `POST …/matches/:matchId/{call,start}` | the organizer, a director or a scorer |
 * | `saveCourtGroups` | `PUT …/court-groups` | the organizer or a director (TASK-246a) |
 * | `saveGolfCourse` | `PUT …/divisions/:divisionId/course` | the organizer or a director (TASK-247a) |
 * | `saveStartList` | `POST …/divisions/:divisionId/rounds/:round/start-list` | the organizer or a director (TASK-247a) |
 * | `seedStepladder` | `POST …/divisions/:divisionId/stepladder` | the organizer or a director; `Idempotency-Key` (TASK-247a) |
 * | `recordStepladderGame` | `POST …/divisions/:divisionId/stepladder/games` | staff; `Idempotency-Key` (TASK-247a) |
 * | `requestVenueHold` | `POST …/divisions/:divisionId/rounds/:round/venue-hold` | the organizer or a director; flag `tournament_venue_holds` asked in the service (TASK-247c) |
 * | `withdrawVenueHold` | `DELETE …/venue-holds/:bookingId` | the organizer or a director (TASK-247c) |
 * | `generateRotatingRound` | `POST …/divisions/:divisionId/rotating/rounds` | the organizer or a director; flag `tournaments_rotating` in the service (TASK-248a) |
 * | `createCircuit`, `saveCircuit` | `POST /tournament-circuits`, `PUT /tournament-circuits/:id` | `@Requires('tournament.create')`; flag `tournaments_circuits` (TASK-248a) |
 * | `addCircuitStop`, `removeCircuitStop` | `POST …/:id/stops`, `DELETE …/:id/stops/:stopId` | `@Requires('tournament.create')`; the circuit's organizer (TASK-248a) |
 * | `setCircuitStopWeek` | `PUT …/:id/stops/:stopId/league-week` | `@Requires('tournament.create')`; the circuit's organizer (TASK-248c) |
 * | `resolveOfflineScore` | `POST …/offline-scores/:scoreId/resolve` | the organizer or a director; `Idempotency-Key` (TASK-248a) |
 *
 * Every write is CSRF-checked, same-origin and session-bound (`guard`), the
 * arrangement `event.actions.ts` has. A refusal comes back named: a `can()`
 * step as `denied:<reason>` (with a quota's `resetsAt`), a tournament refusal
 * as `tournament:<reason>` (`tournament.errors.ts`'s closed list), so the form
 * words it (`TournamentFormError`) instead of showing the API's English.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  IdSchema,
  TOURNAMENT_PARTNER_EMAIL_MAX,
  TOURNAMENT_TEAM_NAME_MAX,
  TournamentCheckoutViewSchema,
  TournamentCircuitViewSchema,
  TournamentRosterRoleSchema,
  TournamentInvitationClaimSchema,
  GRAND_FINAL_RESETS,
  ROTATING_COURTS_MAX,
  ROTATING_ROUNDS_MAX,
  ROTATING_SETTINGS_DEFAULT,
  SWISS_ROUNDS_MAX,
  SWISS_SETTINGS_DEFAULT,
  SWISS_TIEBREAKS,
  TEAM_TIE_RUBBERS_MAX,
  TEAM_TIE_SYSTEM_KEYS,
  TOURNAMENT_DIVISION_SEEDINGS,
  TOURNAMENT_ENTRY_KINDS,
  TOURNAMENT_FORMATS,
  TOURNAMENT_SPORTS,
  TOURNAMENT_STAFF_ROLES,
  currencyDigits,
  isTimeZone,
  parseMajorToMinor,
  zonedLocalToIso,
  TOURNAMENT_COURT_LABEL_MAX,
  type FieldError,
} from '@jeiger/contracts';

import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';
import {
  accountIdIn,
  CIRCUITS_PATH,
  circuitHref,
  circuitManageHref,
  tournamentHref,
  tournamentManageHref,
  TOURNAMENTS_PATH,
} from '@/lib/tournament-view';
import {
  CIRCUIT_FIELDS,
  LEAGUE_WEEK_CODE_PREFIX,
  circuitFormOf,
  leagueEventIdOf,
  leagueWeekFormOf,
  leagueWeekProblemOf,
} from '@/lib/tournament-circuits';
import { eventVenueLeague } from '@/lib/server/events';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { COURT_GROUP_FIELD, courtGroupsFromBoxes } from '@/lib/tournament-court-groups';
import { scoreReportOf, scoringDetailsOf } from '@/lib/tournament-scoring';
import { scorecardInputOf } from '@/lib/tournament-scorecards';
import { golfMatchCardInputOf } from '@/lib/tournament-golf-match';
import {
  courseFromForm,
  startListFromForm,
  stepladderGameFromForm,
} from '@/lib/tournament-aggregate-console';
import {
  VENUE_HOLD_CODE_PREFIX,
  venueHoldProblemOf,
  venueHoldRequestOf,
} from '@/lib/tournament-venue-holds';
import { accessToken } from '@/lib/server/session';
import { manageTournament, publicTournament } from '@/lib/server/tournaments';

/* ------------------------------------------------------------------ helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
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
  return { token };
}

function isFailure<T extends object>(value: ActionFailure | T): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : null;
}

/** A field error keyed by the control's name; the form words it from `tournaments.fieldErrors`. */
function invalid(paths: readonly string[], message: string): ActionFailure {
  const fieldErrors: FieldError[] = paths.map((path) => ({ path, code: 'invalid', message }));
  return failure(message, { fieldErrors, code: 'validation_failed' });
}

/**
 * An API refusal as a form failure. A 403 from the `can()` pipeline carries its
 * step in `details.reason`; any other tournament refusal carries the module's
 * reason there too (`httpErrorOf`), so both arrive named.
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  const reason = error.denyReason;
  if (error.status === 403 && reason !== undefined) {
    const resetsAt = error.envelope.details?.['resetsAt'];
    return failure(error.envelope.message || fallback, {
      code: `denied:${reason}`,
      ...(typeof resetsAt === 'string' ? { details: { resetsAt } } : {}),
    });
  }
  if (reason !== undefined && error.status < 500) {
    return failure(error.envelope.message || fallback, {
      code: `tournament:${reason}`,
      fieldErrors: error.fieldErrors,
    });
  }
  return failure(error.status >= 500 ? fallback : error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.code,
  });
}

const tournamentPath = (tournamentId: string): string =>
  `/tournaments/${encodeURIComponent(tournamentId)}`;

function revalidateTournament(tournamentId: string): void {
  revalidatePath(tournamentHref(tournamentId));
  revalidatePath(tournamentManageHref(tournamentId));
  revalidatePath(TOURNAMENTS_PATH);
}

async function call(
  token: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<unknown> {
  return apiFetch<unknown>({
    forward: await forwardedFromHeaders(),
    method,
    path,
    accessToken: token,
    ...(body === undefined ? {} : { body }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });
}

/* ------------------------------------------------------------ the draft */

const DraftInputSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().max(4000).optional(),
  region: z.string().regex(/^[A-Z]{2}$/u),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  timezone: z.string().refine(isTimeZone),
});

interface DraftBody {
  readonly title: string;
  readonly description?: string | undefined;
  readonly region: string;
  readonly currency: string;
  readonly timezone: string;
  readonly startsAt: string;
  readonly endsAt: string;
}

/** The draft's boxes as the API's body, or the boxes that are wrong. */
function draftBodyOf(form: FormData): DraftBody | ActionFailure {
  const parsed = DraftInputSchema.safeParse({
    title: field(form, 'title') ?? '',
    description: field(form, 'description'),
    region: (field(form, 'region') ?? '').toUpperCase(),
    currency: (field(form, 'currency') ?? '').toUpperCase(),
    timezone: field(form, 'timezone') ?? '',
  });
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    return invalid(paths, 'Check the highlighted boxes.');
  }
  const zone = parsed.data.timezone;
  const startsAt = zonedLocalToIso(
    { date: field(form, 'startDate') ?? '', time: field(form, 'startTime') ?? '' },
    zone,
  );
  const endsAt = zonedLocalToIso(
    { date: field(form, 'endDate') ?? '', time: field(form, 'endTime') ?? '' },
    zone,
  );
  const wrong = [
    ...(startsAt === undefined ? ['startDate'] : []),
    ...(endsAt === undefined ? ['endDate'] : []),
  ];
  if (startsAt === undefined || endsAt === undefined) {
    return invalid(wrong, 'Check the highlighted boxes.');
  }
  if (Date.parse(endsAt) < Date.parse(startsAt)) {
    return invalid(['endDate'], 'The tournament must end after it starts.');
  }
  return { ...parsed.data, startsAt, endsAt };
}

const SportSchema = z.enum(TOURNAMENT_SPORTS);

/** The ruleset the organizer picked (TASK-244i); absent, the API takes the sport's newest. */
function rulesetOf(form: FormData): { rulesetId?: string } | ActionFailure {
  const typed = field(form, 'rulesetId');
  if (typed === undefined) return {};
  const parsed = IdSchema.safeParse(typed);
  return parsed.success ? { rulesetId: parsed.data } : invalid(['rulesetId'], 'Choose a rule set.');
}

/** `POST /tournaments`, then the console for the new draft. */
export async function createTournament(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const sport = SportSchema.safeParse(field(form, 'sport'));
  if (!sport.success) return invalid(['sport'], 'Choose a sport.');
  const body = draftBodyOf(form);
  if ('ok' in body) return body;
  const ruleset = rulesetOf(form);
  if ('ok' in ruleset) return ruleset;

  let id: string;
  try {
    const created = (await call(guarded.token, 'POST', '/tournaments', {
      sport: sport.data,
      title: body.title,
      ...(body.description === undefined ? {} : { description: body.description }),
      region: body.region,
      currency: body.currency,
      timezone: body.timezone,
      startsAt: body.startsAt,
      endsAt: body.endsAt,
      ...ruleset,
    })) as { id?: unknown };
    const parsed = IdSchema.safeParse(created.id);
    if (!parsed.success) return failure('The tournament could not be created.');
    id = parsed.data;
  } catch (error) {
    return fromApi(error, 'The tournament could not be created.');
  }
  revalidatePath(TOURNAMENTS_PATH);
  redirect(tournamentManageHref(id));
}

/** `PATCH /tournaments/:id` — the draft's details. */
export async function saveTournamentDraft(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  const body = draftBodyOf(form);
  if ('ok' in body) return body;
  const ruleset = rulesetOf(form);
  if ('ok' in ruleset) return ruleset;
  try {
    await call(guarded.token, 'PATCH', tournamentPath(tournamentId), {
      ...ruleset,
      title: body.title,
      description: body.description ?? null,
      region: body.region,
      currency: body.currency,
      timezone: body.timezone,
      startsAt: body.startsAt,
      endsAt: body.endsAt,
    });
  } catch (error) {
    return fromApi(error, 'The tournament could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* -------------------------------------------------------------- divisions */

const DivisionInputSchema = z.object({
  name: z.string().min(1).max(80),
  entryKind: z.enum(TOURNAMENT_ENTRY_KINDS),
  format: z.enum(TOURNAMENT_FORMATS),
  capacity: z.coerce.number().int().min(2).max(1024),
  pools: z.coerce.number().int().min(2).max(32).optional(),
  qualifiersPerPool: z.coerce.number().int().min(1).max(8).optional(),
  // TASK-245a: a double elimination's grand final (q1375), a single elimination's seeding (q1374).
  grandFinalReset: z.enum(GRAND_FINAL_RESETS).optional(),
  seeding: z.enum(TOURNAMENT_DIVISION_SEEDINGS).optional(),
  // TASK-248 (q1396): a Swiss division's rounds and what a bye scores.
  swissRounds: z.coerce.number().int().min(1).max(SWISS_ROUNDS_MAX).optional(),
  swissByeScore: z.enum(['0', '1']).optional(),
  // TASK-248a (q1420): a rotating-partner division's rounds and courts (empty: as many as fit).
  rotatingRounds: z.coerce.number().int().min(1).max(ROTATING_ROUNDS_MAX).optional(),
  rotatingCourts: z.coerce.number().int().min(1).max(ROTATING_COURTS_MAX).optional(),
  // TASK-245b (q1440): a table tennis team division's tie system.
  teamTieSystem: z.enum(TEAM_TIE_SYSTEM_KEYS).optional(),
});

/**
 * Add a division (no `divisionId`) or edit one. The fee box is read in the
 * tournament's own currency, re-read from the API rather than taken from the
 * form, so a hand-edited currency field decides nothing.
 */
export async function saveDivision(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  const divisionId = field(form, 'divisionId') === undefined ? undefined : idOf(form, 'divisionId');
  if (divisionId === null) return failure('That division could not be found.');

  const manage = await manageTournament(tournamentId);
  if (manage === null) return failure('That tournament could not be found.');
  if (divisionId !== undefined && manage.tournament.status !== 'draft') {
    return saveDivisionAfterPublish(guarded.token, tournamentId, divisionId, form);
  }

  const parsed = DivisionInputSchema.safeParse({
    name: field(form, 'name') ?? '',
    entryKind: field(form, 'entryKind'),
    format: field(form, 'format'),
    capacity: field(form, 'capacity') ?? '',
    pools: field(form, 'pools'),
    qualifiersPerPool: field(form, 'qualifiersPerPool'),
    grandFinalReset: field(form, 'grandFinalReset'),
    seeding: field(form, 'seeding'),
    swissRounds: field(form, 'swissRounds'),
    swissByeScore: field(form, 'swissByeScore'),
    rotatingRounds: field(form, 'rotatingRounds'),
    rotatingCourts: field(form, 'rotatingCourts'),
    teamTieSystem: field(form, 'teamTieSystem'),
  });
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    return invalid(paths, 'Check the highlighted boxes.');
  }
  const swiss = parsed.data.format === 'swiss';
  if (swiss && parsed.data.swissRounds === undefined) {
    return invalid(['swissRounds'], 'A Swiss division needs its number of rounds.');
  }
  const rotating = parsed.data.format === 'rotating_partners';
  if (rotating && parsed.data.rotatingRounds === undefined) {
    return invalid(['rotatingRounds'], 'A rotating-partner division needs its number of rounds.');
  }
  // TASK-245b (q1440): a table tennis team division plays ties, and names their system.
  const ties = manage.tournament.sport === 'table_tennis' && parsed.data.entryKind === 'team';
  if (ties && parsed.data.teamTieSystem === undefined) {
    return invalid(['teamTieSystem'], 'A team division plays ties: choose the team system.');
  }
  const pooled = parsed.data.format === 'pools_knockout';
  if (pooled && (parsed.data.pools === undefined || parsed.data.qualifiersPerPool === undefined)) {
    return invalid(
      [
        ...(parsed.data.pools === undefined ? ['pools'] : []),
        ...(parsed.data.qualifiersPerPool === undefined ? ['qualifiersPerPool'] : []),
      ],
      'Pools then knockout needs a number of pools and how many go through from each.',
    );
  }

  const feeText = field(form, 'entryFee');
  const entryFeeMinor =
    feeText === undefined
      ? 0
      : parseMajorToMinor(feeText, currencyDigits(manage.tournament.currency));
  if (entryFeeMinor === undefined) return invalid(['entryFee'], 'Enter the fee as an amount.');

  const body = {
    name: parsed.data.name,
    entryKind: parsed.data.entryKind,
    format: parsed.data.format,
    capacity: parsed.data.capacity,
    pools: pooled ? (parsed.data.pools ?? null) : null,
    qualifiersPerPool: pooled ? (parsed.data.qualifiersPerPool ?? null) : null,
    thirdPlace:
      form.get('thirdPlace') === 'on' &&
      parsed.data.format !== 'round_robin' &&
      parsed.data.format !== 'double_elimination' &&
      parsed.data.format !== 'swiss' &&
      !rotating,
    // Each only where its format uses it; the API refuses it anywhere else.
    ...(parsed.data.format === 'double_elimination'
      ? { grandFinalReset: parsed.data.grandFinalReset ?? 'double' }
      : {}),
    ...(parsed.data.format === 'single_elimination'
      ? { seeding: parsed.data.seeding ?? 'standard' }
      : {}),
    // TASK-248: the tie-breaks ticked, in the catalogue's order.
    ...(swiss
      ? {
          swiss: {
            rounds: parsed.data.swissRounds ?? SWISS_SETTINGS_DEFAULT.rounds,
            byeScore: parsed.data.swissByeScore === '0' ? 0 : 1,
            tiebreaks: SWISS_TIEBREAKS.filter(
              (tiebreak) => form.get(`tiebreak_${tiebreak}`) === 'on',
            ),
          },
        }
      : {}),
    // TASK-248a: an empty courts box plays as many games as four-somes fit.
    ...(rotating
      ? {
          rotating: {
            rounds: parsed.data.rotatingRounds ?? ROTATING_SETTINGS_DEFAULT.rounds,
            courts: parsed.data.rotatingCourts ?? null,
          },
        }
      : {}),
    // TASK-245b: the tie stops once a team clinches it unless the box says play every rubber.
    ...(ties && parsed.data.teamTieSystem !== undefined
      ? {
          teamTie: {
            system: parsed.data.teamTieSystem,
            stopOnClinch: form.get('teamTiePlayAll') !== 'on',
          },
        }
      : {}),
    entryFeeMinor,
  };
  try {
    await call(
      guarded.token,
      divisionId === undefined ? 'POST' : 'PATCH',
      divisionId === undefined
        ? `${tournamentPath(tournamentId)}/divisions`
        : `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}`,
      divisionId === undefined
        ? {
            ...body,
            // A new division omits the pool boxes it does not use (`@IsOptional`).
            pools: body.pools ?? undefined,
            qualifiersPerPool: body.qualifiersPerPool ?? undefined,
          }
        : body,
    );
  } catch (error) {
    return fromApi(error, 'The division could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

const LimitedDivisionSchema = z.object({
  name: z.string().min(1).max(80),
  capacity: z.coerce.number().int().min(2).max(1024),
});

/**
 * TASK-244i: a published division's safe edit — its name, and a capacity never
 * below the places held (the API checks that under the division lock and says
 * `capacity_below_held`; anything else is `division_locked`).
 */
async function saveDivisionAfterPublish(
  token: string,
  tournamentId: string,
  divisionId: string,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = LimitedDivisionSchema.safeParse({
    name: field(form, 'name') ?? '',
    capacity: field(form, 'capacity') ?? '',
  });
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    return invalid(paths, 'Check the highlighted boxes.');
  }
  try {
    await call(
      token,
      'PATCH',
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}`,
      parsed.data,
    );
  } catch (error) {
    return fromApi(error, 'The division could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/** TASK-244i · `DELETE …/divisions/:divisionId` — a draft's, or one holding no place. */
export async function removeDivision(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const divisionId = idOf(form, 'divisionId');
  if (tournamentId === null || divisionId === null) {
    return failure('That division could not be found.');
  }
  if (form.get('confirm') !== 'yes') return invalid(['confirm'], 'Confirm the removal.');
  try {
    await call(
      guarded.token,
      'DELETE',
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}`,
    );
  } catch (error) {
    return fromApi(error, 'The division could not be removed.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* -------------------------------------------------------------- lifecycle */

const MOVE_PATH = {
  publish: 'publish',
  open: 'registration/open',
  close: 'registration/close',
  draw: 'draw',
} as const;
const MoveSchema = z.enum(['publish', 'open', 'close', 'draw']);

/** Publish, open or close registration, or lock the draw. */
export async function moveTournament(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  const move = MoveSchema.safeParse(field(form, 'move'));
  if (!move.success) return failure('Choose what to do.');
  try {
    await call(guarded.token, 'POST', `${tournamentPath(tournamentId)}/${MOVE_PATH[move.data]}`);
  } catch (error) {
    return fromApi(error, 'Nothing was changed. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/** `POST …/cancel` — any state before completed, with an optional reason. */
export async function cancelTournament(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  if (form.get('confirm') !== 'yes') return invalid(['confirm'], 'Confirm the cancellation.');
  const reason = field(form, 'reason');
  if (reason !== undefined && reason.length > 500) {
    return invalid(['reason'], 'Keep the reason under 500 characters.');
  }
  try {
    await call(
      guarded.token,
      'POST',
      `${tournamentPath(tournamentId)}/cancel`,
      reason === undefined ? {} : { reason },
    );
  } catch (error) {
    return fromApi(error, 'The tournament could not be cancelled.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/** `PUT …/entries/:entryId/seed` — an empty box clears the seed (registration order). */
export async function setEntrySeed(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const entryId = idOf(form, 'entryId');
  if (tournamentId === null || entryId === null) return failure('That entry could not be found.');
  const typed = field(form, 'seed');
  const seed = typed === undefined ? null : Number(typed);
  if (seed !== null && (!Number.isInteger(seed) || seed < 1 || seed > 1024)) {
    return invalid(['seed'], 'A seed is a whole number from 1.');
  }
  try {
    await call(
      guarded.token,
      'PUT',
      `${tournamentPath(tournamentId)}/entries/${encodeURIComponent(entryId)}/seed`,
      { seed },
    );
  } catch (error) {
    return fromApi(error, 'The seed could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ------------------------------------------------------------------ staff */

const StaffRoleSchema = z.enum(TOURNAMENT_STAFF_ROLES);

/** `POST …/staff` — by account (a profile link or the account id). */
export async function addTournamentStaff(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  const userId = accountIdIn(field(form, 'account'));
  if (userId === undefined) return invalid(['account'], 'Paste their profile link.');
  const role = StaffRoleSchema.safeParse(field(form, 'role'));
  if (!role.success) return invalid(['role'], 'Choose a role.');
  try {
    await call(guarded.token, 'POST', `${tournamentPath(tournamentId)}/staff`, {
      userId,
      role: role.data,
    });
  } catch (error) {
    return fromApi(error, 'That person could not be added.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/** `DELETE …/staff/:userId`. */
export async function removeTournamentStaff(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const userId = idOf(form, 'userId');
  if (tournamentId === null || userId === null) return failure('That person could not be found.');
  try {
    await call(
      guarded.token,
      'DELETE',
      `${tournamentPath(tournamentId)}/staff/${encodeURIComponent(userId)}`,
    );
  } catch (error) {
    return fromApi(error, 'That person could not be removed.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ----------------------------------------------------------------- entries */

const PartnerEmailSchema = z.email().max(TOURNAMENT_PARTNER_EMAIL_MAX);

/**
 * A doubles partner: by account (a pasted link wins over the friend picked) or,
 * TASK-244i, by email address — one or the other, never both (the API answers
 * both with `partner_invalid`).
 */
function partnerOf(
  form: FormData,
): { partnerUserId: string } | { partnerEmail: string } | ActionFailure {
  const typed = field(form, 'partnerAccount');
  const email = field(form, 'partnerEmail');
  if (typed !== undefined && accountIdIn(typed) === undefined) {
    return invalid(['partnerAccount'], 'Paste your partner’s profile link.');
  }
  if (email !== undefined) {
    if (typed !== undefined) {
      return invalid(['partnerEmail'], 'Name your partner by link or by email, not both.');
    }
    const parsed = PartnerEmailSchema.safeParse(email);
    if (!parsed.success) return invalid(['partnerEmail'], 'Enter your partner’s email address.');
    // A friend left picked in the list gives way to the address typed.
    return { partnerEmail: parsed.data };
  }
  const partnerUserId = accountIdIn(typed) ?? accountIdIn(field(form, 'partnerFriend'));
  if (partnerUserId === undefined) return invalid(['partnerAccount'], 'Choose your partner.');
  return { partnerUserId };
}

/**
 * `POST …/divisions/:divisionId/entries` — singles, or doubles naming a partner
 * (a friend picked from the list, or a profile link pasted; the pasted one wins),
 * or TASK-246 a team under its name (the roster is invited afterwards).
 * The key is minted by the form when it is pressed and reused on a retry.
 */
export async function registerEntry(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const divisionId = idOf(form, 'divisionId');
  if (tournamentId === null || divisionId === null) {
    return failure('That division could not be found.');
  }
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  const kind = form.get('entryKind');
  let body: ReturnType<typeof partnerOf> | { teamName: string } | Record<never, never> = {};
  if (kind === 'doubles') {
    body = partnerOf(form);
  } else if (kind === 'team') {
    const teamName = field(form, 'teamName');
    if (teamName === undefined || teamName.length > TOURNAMENT_TEAM_NAME_MAX) {
      return invalid(['teamName'], 'Name your team.');
    }
    body = { teamName };
  }
  if (isFailure(body)) return body;
  try {
    await call(
      guarded.token,
      'POST',
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/entries`,
      body,
      idempotencyKey,
    );
  } catch (error) {
    return fromApi(error, 'You could not be entered.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

const ENTRY_MOVE_PATH = {
  accept_partner: 'partner/accept',
  decline_partner: 'partner/decline',
  accept_offer: 'offer/accept',
  withdraw: 'withdraw',
} as const;
const EntryMoveSchema = z.enum(['accept_partner', 'decline_partner', 'accept_offer', 'withdraw']);

/** Answer a partner invitation, take a waitlist offer, or withdraw. */
export async function answerEntry(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const entryId = idOf(form, 'entryId');
  if (tournamentId === null || entryId === null) return failure('That entry could not be found.');
  const move = EntryMoveSchema.safeParse(field(form, 'move'));
  if (!move.success) return failure('Choose what to do.');
  try {
    await call(
      guarded.token,
      'POST',
      `${tournamentPath(tournamentId)}/entries/${encodeURIComponent(entryId)}/${ENTRY_MOVE_PATH[move.data]}`,
    );
  } catch (error) {
    return fromApi(error, 'Nothing was changed. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ------------------------------------------------------------- rosters */

const rosterPath = (tournamentId: string, entryId: string): string =>
  `${tournamentPath(tournamentId)}/entries/${encodeURIComponent(entryId)}/roster`;

/**
 * TASK-246 · `POST …/entries/:entryId/roster` — the captain invites a player or
 * a coach by a pasted profile link. The key is minted by the form at the press
 * and kept for a retry of the same press.
 */
export async function inviteRosterMember(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const entryId = idOf(form, 'entryId');
  if (tournamentId === null || entryId === null) return failure('That entry could not be found.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  const userId = accountIdIn(field(form, 'memberAccount'));
  if (userId === undefined) return invalid(['memberAccount'], 'Paste their profile link.');
  const role = TournamentRosterRoleSchema.safeParse(field(form, 'role'));
  if (!role.success) return invalid(['role'], 'Choose player or coach.');
  try {
    await call(
      guarded.token,
      'POST',
      rosterPath(tournamentId, entryId),
      { userId, role: role.data },
      idempotencyKey,
    );
  } catch (error) {
    return fromApi(error, 'They could not be invited.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

const RosterMoveSchema = z.enum(['accept_roster', 'decline_roster', 'leave_roster', 'remove']);

/**
 * TASK-246 · answer a roster invitation (`…/roster/{accept,decline}`), leave a
 * team, or as its captain remove a member (`DELETE …/roster/:userId`).
 */
export async function moveRoster(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const entryId = idOf(form, 'entryId');
  if (tournamentId === null || entryId === null) return failure('That entry could not be found.');
  const move = RosterMoveSchema.safeParse(field(form, 'move'));
  if (!move.success) return failure('Choose what to do.');
  const base = rosterPath(tournamentId, entryId);
  try {
    if (move.data === 'accept_roster' || move.data === 'decline_roster') {
      await call(
        guarded.token,
        'POST',
        `${base}/${move.data === 'accept_roster' ? 'accept' : 'decline'}`,
      );
    } else {
      const userId = idOf(form, 'userId');
      if (userId === null) return failure('That member could not be found.');
      await call(guarded.token, 'DELETE', `${base}/${encodeURIComponent(userId)}`);
    }
  } catch (error) {
    return fromApi(error, 'Nothing was changed. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ------------------------------------------------------- email invitations */

/**
 * TASK-244i · `POST …/invitations/claim` — the signed-in visitor claims the
 * partner invitation an emailed link carried, then lands on the tournament
 * page, which reads nothing from the token. The token goes back in the form
 * body, never into the URL the redirect lands on.
 */
export async function claimTournamentInvitation(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  const claim = TournamentInvitationClaimSchema.safeParse({ token: field(form, 'token') ?? '' });
  if (!claim.success) {
    return failure('This invitation link is incomplete.', { code: 'tournament:not_found' });
  }
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  try {
    await call(
      guarded.token,
      'POST',
      `${tournamentPath(tournamentId)}/invitations/claim`,
      claim.data,
      idempotencyKey,
    );
  } catch (error) {
    return fromApi(error, 'The invitation could not be accepted.');
  }
  revalidateTournament(tournamentId);
  redirect(tournamentHref(tournamentId));
}

/* ------------------------------------------------------------------ money */

export interface ShareCheckout {
  readonly paymentId: string;
  /** `null` once nothing is left to confirm by card. */
  readonly clientSecret: string | null;
}

/**
 * `POST …/entries/:entryId/checkout` — a card share: the viewer's own, or as
 * captain a partner's (`paymentId`, q1362). Answers the client secret Stripe
 * Elements confirms; the key is minted by the form at the press.
 */
export async function checkoutTournamentShare(
  _previous: ActionResult<ShareCheckout> | undefined,
  form: FormData,
): Promise<ActionResult<ShareCheckout>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const entryId = idOf(form, 'entryId');
  if (tournamentId === null || entryId === null) return failure('That entry could not be found.');
  const paymentId = field(form, 'paymentId') === undefined ? undefined : idOf(form, 'paymentId');
  if (paymentId === null) return failure('That share could not be found.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  try {
    const answer = TournamentCheckoutViewSchema.safeParse(
      await call(
        guarded.token,
        'POST',
        `${tournamentPath(tournamentId)}/entries/${encodeURIComponent(entryId)}/checkout`,
        paymentId === undefined ? {} : { paymentId },
        idempotencyKey,
      ),
    );
    if (!answer.success) return failure('The payment could not be started.');
    return success({ paymentId: answer.data.paymentId, clientSecret: answer.data.clientSecret });
  } catch (error) {
    return fromApi(error, 'The payment could not be started.');
  }
}

const MarkSchema = z.enum(['paid', 'refunded']);

/**
 * `POST …/payments/:paymentId/{mark-paid,mark-refunded}` — the organizer (or a
 * director) records offline money by hand, with the reference that proves it.
 */
export async function markOfflineShare(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const entryId = idOf(form, 'entryId');
  const paymentId = idOf(form, 'paymentId');
  if (tournamentId === null || entryId === null || paymentId === null) {
    return failure('That share could not be found.');
  }
  const mark = MarkSchema.safeParse(field(form, 'mark'));
  if (!mark.success) return failure('Choose what to record.');
  const reference = field(form, 'reference');
  if (reference === undefined || reference.length > 500) {
    return invalid(['reference'], 'Enter the receipt or transfer reference.');
  }
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  const route = mark.data === 'paid' ? 'mark-paid' : 'mark-refunded';
  try {
    await call(
      guarded.token,
      'POST',
      `${tournamentPath(tournamentId)}/entries/${encodeURIComponent(entryId)}/payments/${encodeURIComponent(paymentId)}/${route}`,
      { reference },
      idempotencyKey,
    );
  } catch (error) {
    return fromApi(error, 'Nothing was recorded. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/** `POST /me/tournament-fee-bills/:billId/pay` — charge the saved card now. */
export async function payTournamentFeeBill(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const billId = idOf(form, 'billId');
  if (billId === null) return failure('That bill could not be found.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  try {
    await call(
      guarded.token,
      'POST',
      `/me/tournament-fee-bills/${encodeURIComponent(billId)}/pay`,
      undefined,
      idempotencyKey,
    );
  } catch (error) {
    return fromApi(error, 'The bill could not be paid.');
  }
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId !== null) revalidateTournament(tournamentId);
  return success(null);
}

/* ---------------------------------------------------------------- scoring */

/**
 * A scoring refusal as a form failure: `fromApi`'s naming, plus the facts the
 * form words — `invalid_score`'s problem and game, `schedule_conflict`'s
 * problems, `ruling_required`'s affected matches (`scoringDetailsOf`).
 */
function scoringFromApi(error: unknown, fallback: string): ActionFailure {
  const named = fromApi(error, fallback);
  if (!(error instanceof ApiError)) return named;
  const facts = scoringDetailsOf(error.envelope.details);
  if (Object.keys(facts).length === 0) return named;
  return failure(named.message, {
    fieldErrors: named.fieldErrors,
    ...(named.code === undefined ? {} : { code: named.code }),
    details: { ...named.details, ...facts },
  });
}

const matchPath = (tournamentId: string, matchId: string): string =>
  `${tournamentPath(tournamentId)}/matches/${encodeURIComponent(matchId)}`;

/** `TournamentMatchReasonDto`'s ceiling. */
const REASON_MAX = 500;

function reasonOf(form: FormData): string | ActionFailure {
  const reason = field(form, 'reason');
  if (reason === undefined || reason.length > REASON_MAX) {
    return invalid(['reason'], 'Say why, in under 500 characters.');
  }
  return reason;
}

const ScoreModeSchema = z.enum(['report', 'ruling', 'correction']);

/**
 * Report a score (a player of the match, or staff), decide a reported or
 * disputed one (`ruling`), or correct a final one (`correction`) — the last two
 * with a reason. The boxes are read by `scoreReportOf`; whether the score is
 * possible under the frozen rules is the API's answer (`invalid_score`). A
 * correction that reaches a started match is recorded and answered 409
 * `ruling_required` with the matches it would change.
 */
export async function scoreMatch(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const matchId = idOf(form, 'matchId');
  if (tournamentId === null || matchId === null) return failure('That match could not be found.');
  const mode = ScoreModeSchema.safeParse(field(form, 'mode'));
  if (!mode.success) return failure('Choose what to do.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  const read = scoreReportOf(form);
  if (!read.ok) return invalid(read.paths, 'Check the highlighted boxes.');
  let reason: string | undefined;
  if (mode.data !== 'report') {
    const typed = reasonOf(form);
    if (typeof typed !== 'string') return typed;
    reason = typed;
  }
  try {
    await call(
      guarded.token,
      'POST',
      `${matchPath(tournamentId, matchId)}/${mode.data}`,
      { ...read.report, ...(reason === undefined ? {} : { reason }) },
      idempotencyKey,
    );
  } catch (error) {
    return scoringFromApi(error, 'The score could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

const ANSWER_ROUTE = {
  confirm: 'confirm',
  dispute: 'dispute',
  uphold: 'correction/uphold',
  reject: 'correction/reject',
} as const;
const AnswerSchema = z.enum(['confirm', 'dispute', 'uphold', 'reject']);

/**
 * Confirm or dispute the score the other side reported (a dispute says why),
 * or, as the organizer or a director, uphold or reject a correction that waits
 * for a ruling (with the reason).
 */
export async function answerMatch(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const matchId = idOf(form, 'matchId');
  if (tournamentId === null || matchId === null) return failure('That match could not be found.');
  const move = AnswerSchema.safeParse(field(form, 'move'));
  if (!move.success) return failure('Choose what to do.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  let body: { reason: string } | undefined;
  if (move.data !== 'confirm') {
    const reason = reasonOf(form);
    if (typeof reason !== 'string') return reason;
    body = { reason };
  }
  try {
    await call(
      guarded.token,
      'POST',
      `${matchPath(tournamentId, matchId)}/${ANSWER_ROUTE[move.data]}`,
      body,
      idempotencyKey,
    );
  } catch (error) {
    return scoringFromApi(error, 'Nothing was changed. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/**
 * `PUT …/matches/:matchId/schedule` — a court and a start, read in the
 * tournament's own zone re-read from the API (never a zone the form sent);
 * both time boxes empty clears the time, an empty court clears the court. A
 * clash anywhere in the tournament is refused whole (`schedule_conflict`, each
 * problem named).
 */
export async function scheduleMatch(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const matchId = idOf(form, 'matchId');
  if (tournamentId === null || matchId === null) return failure('That match could not be found.');
  const court = field(form, 'courtLabel');
  if (court !== undefined && court.length > TOURNAMENT_COURT_LABEL_MAX) {
    return invalid(['courtLabel'], 'Keep the court name short.');
  }
  const date = field(form, 'date');
  const time = field(form, 'time');
  let scheduledAt: string | null = null;
  if (date !== undefined || time !== undefined) {
    const tournament = await publicTournament(tournamentId);
    if (tournament === null) return failure('That tournament could not be found.');
    const iso = zonedLocalToIso({ date: date ?? '', time: time ?? '' }, tournament.timezone);
    if (iso === undefined) {
      return invalid(['date', 'time'], 'Enter a date and a time.');
    }
    scheduledAt = iso;
  }
  try {
    await call(guarded.token, 'PUT', `${matchPath(tournamentId, matchId)}/schedule`, {
      courtLabel: court ?? null,
      scheduledAt,
    });
  } catch (error) {
    return scoringFromApi(error, 'The schedule could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

const RunSchema = z.enum(['call', 'start']);

/** `POST …/matches/:matchId/{call,start}` — call a scheduled match to its court, then start it. */
export async function runMatch(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const matchId = idOf(form, 'matchId');
  if (tournamentId === null || matchId === null) return failure('That match could not be found.');
  const move = RunSchema.safeParse(field(form, 'move'));
  if (!move.success) return failure('Choose what to do.');
  try {
    await call(guarded.token, 'POST', `${matchPath(tournamentId, matchId)}/${move.data}`);
  } catch (error) {
    return scoringFromApi(error, 'Nothing was changed. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/**
 * TASK-246a (`TRN-6`, q1384): `PUT …/court-groups` — the courts that share one
 * floor, one box per group, replacing every group the tournament had (an empty
 * list clears them). The boxes are read by the same schema the API applies, so a
 * group of one court is named on its box before any request.
 */
export async function saveCourtGroups(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  const boxes = form
    .getAll(COURT_GROUP_FIELD)
    .filter((value): value is string => typeof value === 'string');
  const read = courtGroupsFromBoxes(boxes);
  if (!read.ok) {
    return invalid(read.paths, 'List at least two different courts, separated by commas.');
  }
  try {
    await call(guarded.token, 'PUT', `${tournamentPath(tournamentId)}/court-groups`, {
      courtGroups: read.groups,
    });
  } catch (error) {
    return fromApi(error, 'The court groups could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ------------------------------------------------- golf and bowling cards */

const RoundSchema = z.coerce.number().int().min(1).max(4);

/**
 * TASK-247 (`TRN-10`, q1387–q1394): record a golf or bowling card — the scores
 * as they stand and each player's entered handicap (a Handicap Index with its
 * source and date, or a bowling average) — from the version the page read. A
 * card that moved since is refused `scorecard_stale`; the rules (holes, games,
 * 0–300) are the API's answer (`invalid_scorecard`).
 */
export async function recordScorecard(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const divisionId = idOf(form, 'divisionId');
  const entryId = idOf(form, 'entryId');
  const round = RoundSchema.safeParse(field(form, 'round'));
  if (tournamentId === null || divisionId === null || entryId === null || !round.success) {
    return failure('That card could not be found.');
  }
  const read = scorecardInputOf(form);
  if (!read.ok) return invalid(read.paths, 'Check the highlighted boxes.');
  try {
    await call(
      guarded.token,
      'PUT',
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/scorecards/${encodeURIComponent(entryId)}/rounds/${String(round.data)}`,
      read.input,
    );
  } catch (error) {
    return scoringFromApi(error, 'The card could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/**
 * TASK-247b (`TRN-10`, q1408–q1410): `PUT /tournaments/:id/matches/:matchId/golf-card`
 * — a golf match-play card: each side's players with the index as entered and
 * strokes per hole, from the version the page read. A card that decides the
 * match reports its result with it (the other side confirms it as any score).
 */
export async function recordGolfMatchCard(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const matchId = idOf(form, 'matchId');
  if (tournamentId === null || matchId === null) return failure('That match could not be found.');
  const read = golfMatchCardInputOf(form);
  if (!read.ok) return invalid(read.paths, 'Check the highlighted boxes.');
  try {
    await call(
      guarded.token,
      'PUT',
      `${tournamentPath(tournamentId)}/matches/${encodeURIComponent(matchId)}/golf-card`,
      read.input,
    );
  } catch (error) {
    return scoringFromApi(error, 'The card could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/**
 * TASK-245b (`TRN-7`, `TRN-10`, q1441): `POST /tournaments/:id/matches/:matchId/tie/rubbers`
 * — the next rubber of a table tennis team tie, its games read like a match's
 * (`scoreReportOf`). The rubber that decides the tie reports its result, which
 * the other team confirms as any score.
 */
export async function recordTieRubber(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const matchId = idOf(form, 'matchId');
  if (tournamentId === null || matchId === null) return failure('That match could not be found.');
  const rubber = Number(field(form, 'rubber'));
  if (!Number.isInteger(rubber) || rubber < 0 || rubber >= TEAM_TIE_RUBBERS_MAX) {
    return failure('Reload the page and try again.');
  }
  const read = scoreReportOf(form);
  if (!read.ok) return invalid(read.paths, 'Check the highlighted boxes.');
  try {
    await call(guarded.token, 'POST', `${matchPath(tournamentId, matchId)}/tie/rubbers`, {
      rubber,
      ...read.report,
    });
  } catch (error) {
    return scoringFromApi(error, 'The rubber could not be saved.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* --------------------------------- TASK-247a: the golf and bowling console */

const divisionPath = (tournamentId: string, divisionId: string): string =>
  `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}`;

/** The tournament and division a console form names, or `null`. */
function divisionOf(form: FormData): { tournamentId: string; divisionId: string } | null {
  const tournamentId = idOf(form, 'tournamentId');
  const divisionId = idOf(form, 'divisionId');
  return tournamentId === null || divisionId === null ? null : { tournamentId, divisionId };
}

/**
 * TASK-247a (`TRN-10`, q1388): `PUT …/divisions/:divisionId/course` — a golf
 * division's tee: its ratings and each hole's par and stroke index, read by the
 * contracts' `GolfCourseSchema` before any request. The API refuses a card of
 * the wrong length for the ruleset and a change once a card is recorded.
 */
export async function saveGolfCourse(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const scope = divisionOf(form);
  if (scope === null) return failure('That division could not be found.');
  const read = courseFromForm(form);
  if (!read.ok) return invalid(read.paths, 'Check the highlighted boxes.');
  try {
    await call(
      guarded.token,
      'PUT',
      `${divisionPath(scope.tournamentId, scope.divisionId)}/course`,
      { course: read.value },
    );
  } catch (error) {
    return scoringFromApi(error, 'The course could not be saved.');
  }
  revalidateTournament(scope.tournamentId);
  return success(null);
}

/**
 * TASK-247a (`TRN-10`, q1389, q1393): `POST …/rounds/:round/start-list` — tee
 * times off one tee or two, a shotgun, or bowling squads on lane pairs. The
 * first start is read in the tournament's own zone re-read from the API, never
 * a zone the form sent. Entries are placed in draw-seed order by the API.
 */
export async function saveStartList(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const scope = divisionOf(form);
  const round = RoundSchema.safeParse(field(form, 'round'));
  if (scope === null) return failure('That division could not be found.');
  if (!round.success) return invalid(['round'], 'Choose a round.');
  const tournament = await publicTournament(scope.tournamentId);
  if (tournament === null) return failure('That tournament could not be found.');
  const read = startListFromForm(form, tournament.timezone);
  if (!read.ok) return invalid(read.paths, 'Check the highlighted boxes.');
  try {
    await call(
      guarded.token,
      'POST',
      `${divisionPath(scope.tournamentId, scope.divisionId)}/rounds/${String(round.data)}/start-list`,
      read.value,
    );
  } catch (error) {
    return scoringFromApi(error, 'The start list could not be made.');
  }
  revalidateTournament(scope.tournamentId);
  return success(null);
}

/**
 * TASK-247a (`TRN-10`, q1394): `POST …/stepladder` — seed a bowling stepladder
 * from the complete qualifying leaderboard. A second press is refused
 * `stepladder_exists`, so nothing is seeded twice.
 */
export async function seedStepladder(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const scope = divisionOf(form);
  if (scope === null) return failure('That division could not be found.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  try {
    await call(
      guarded.token,
      'POST',
      `${divisionPath(scope.tournamentId, scope.divisionId)}/stepladder`,
      undefined,
      idempotencyKey,
    );
  } catch (error) {
    return scoringFromApi(error, 'The stepladder could not be seeded.');
  }
  revalidateTournament(scope.tournamentId);
  return success(null);
}

/**
 * TASK-247a (`TRN-10`, q1394): `POST …/stepladder/games` — the next game's
 * scratch pins for each side, the roll-off's winner on equal totals, and the
 * stepladder's version as read (a stale write is `scorecard_stale`).
 */
export async function recordStepladderGame(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const scope = divisionOf(form);
  if (scope === null) return failure('That division could not be found.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  const read = stepladderGameFromForm(form);
  if (!read.ok) return invalid(read.paths, 'Check the highlighted boxes.');
  try {
    await call(
      guarded.token,
      'POST',
      `${divisionPath(scope.tournamentId, scope.divisionId)}/stepladder/games`,
      read.value,
      idempotencyKey,
    );
  } catch (error) {
    return scoringFromApi(error, 'The game could not be saved.');
  }
  revalidateTournament(scope.tournamentId);
  return success(null);
}

/* ------------------------------------------------------------- Swiss rounds */

/**
 * TASK-248 (`TRN-3`, q1396): the organizer or a director pairs the next Swiss
 * round. The API pairs it from the scores as they stand and refuses
 * (`swiss_round_not_ready`) while a match of the round before is open or when
 * every round is paired; a second press answers the same refusal, so nothing
 * is paired twice.
 */
export async function pairSwissRound(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const divisionId = idOf(form, 'divisionId');
  if (tournamentId === null || divisionId === null) {
    return failure('That division could not be found.');
  }
  try {
    await call(
      guarded.token,
      'POST',
      `${tournamentPath(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/swiss/rounds`,
    );
  } catch (error) {
    return scoringFromApi(error, 'The round could not be paired. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ----------------------------- TASK-247c: holding a round at the venue */

/** The most rounds a golf or bowling ruleset plays (both schemas' bound). */
const VENUE_HOLD_ROUNDS_MAX = 4;

/**
 * A venue-hold refusal: `venue_hold_invalid` with its `details.problem`, and
 * `venue_hold_exists`, travel as `venue:<problem>` so the panel words them
 * (`venueHoldProblemOf`); everything else is `fromApi`'s naming.
 */
function venueHoldFromApi(error: unknown, fallback: string): ActionFailure {
  const named = fromApi(error, fallback);
  if (!(error instanceof ApiError)) return named;
  const reason = error.denyReason;
  if (reason !== 'venue_hold_invalid' && reason !== 'venue_hold_exists') return named;
  const problem = venueHoldProblemOf(reason, error.envelope.details?.['problem']);
  return failure(named.message, {
    code: `${VENUE_HOLD_CODE_PREFIX}${problem}`,
    fieldErrors: named.fieldErrors,
  });
}

/**
 * TASK-247c (`TRN-6`, `RST-7`; q1412, q1417): `POST …/divisions/:divisionId/
 * rounds/:round/venue-hold` — ask the venue the organizer picked to keep a
 * round's window (tee times, a shotgun or a bowling round's lanes). A request,
 * never a hold: the venue answers on its own console.
 */
export async function requestVenueHold(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  if (tournamentId === null) return failure('That tournament could not be found.');
  const read = venueHoldRequestOf(form, VENUE_HOLD_ROUNDS_MAX);
  if (!read.ok) return invalid(read.paths, 'Choose a division, a round and a venue.');
  try {
    await call(
      guarded.token,
      'POST',
      `${divisionPath(tournamentId, read.divisionId)}/rounds/${String(read.round)}/venue-hold`,
      read.input,
    );
  } catch (error) {
    return venueHoldFromApi(error, 'The venue could not be asked just now.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/**
 * TASK-247c (q1412): `DELETE /tournaments/:id/venue-holds/:bookingId` — withdraw a
 * request, or an accepted hold (the venue's sheet reopens).
 */
export async function withdrawVenueHold(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const bookingId = idOf(form, 'bookingId');
  if (tournamentId === null || bookingId === null) {
    return failure('That request could not be found.');
  }
  try {
    await call(
      guarded.token,
      'DELETE',
      `${tournamentPath(tournamentId)}/venue-holds/${encodeURIComponent(bookingId)}`,
    );
  } catch (error) {
    return venueHoldFromApi(error, 'The request could not be withdrawn just now.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ------------------------------------------- TASK-248a: rotating partners */

/**
 * TASK-248a (`TRN-3`, q1420): the organizer or a director generates the next
 * rotating-partner round. The API refuses (`rotating_round_not_ready`) while a
 * game of the round before is open or when every round is generated; a second
 * press answers the same refusal, so nothing is generated twice.
 */
export async function generateRotatingRound(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const divisionId = idOf(form, 'divisionId');
  if (tournamentId === null || divisionId === null) {
    return failure('That division could not be found.');
  }
  try {
    await call(guarded.token, 'POST', `${divisionPath(tournamentId, divisionId)}/rotating/rounds`);
  } catch (error) {
    return fromApi(error, 'The round could not be generated. Try again.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}

/* ------------------------------------------- TASK-248a: the circuit console */

/** A circuit box the form words (`tournaments.circuitConsole.errors.<box>`). */
function circuitInvalid(fields: readonly string[]): ActionFailure {
  return invalid(fields, 'Check the highlighted boxes.');
}

/**
 * The league the form names (q1401, q1423): ticked "not in a league" → `null`;
 * an event named → that event's series league, read as the organizer (so only
 * their own is found); nothing typed → the league the circuit names now.
 */
async function circuitLeagueOf(form: FormData): Promise<string | null | ActionFailure> {
  if (form.get(CIRCUIT_FIELDS.noLeague) === 'on') return null;
  const named = leagueEventIdOf(field(form, CIRCUIT_FIELDS.leagueEvent) ?? '');
  if (named === null) return circuitInvalid(['leagueEvent']);
  if (named === undefined) return idOf(form, CIRCUIT_FIELDS.venueLeagueId);
  const read = await eventVenueLeague(named);
  return read?.league?.id ?? circuitInvalid(['leagueEvent']);
}

/**
 * TASK-248a: `POST /tournament-circuits` — a new circuit; on success the
 * organizer lands on its console.
 */
export async function createCircuit(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const read = circuitFormOf(form);
  if (!read.ok) return circuitInvalid(read.fields);
  const league = await circuitLeagueOf(form);
  if (league !== null && typeof league === 'object') return league;
  let created: unknown;
  try {
    created = await call(guarded.token, 'POST', '/tournament-circuits', {
      name: read.name,
      description: read.description,
      points: read.points,
      venueLeagueId: league,
    });
  } catch (error) {
    return fromApi(error, 'The circuit could not be created.');
  }
  const view = TournamentCircuitViewSchema.safeParse(created);
  revalidatePath(CIRCUITS_PATH);
  if (!view.success) return success(null);
  redirect(circuitManageHref(view.data.id));
}

/** TASK-248a: `PUT /tournament-circuits/:id` — the name, the points schedule and the league. */
export async function saveCircuit(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const circuitId = idOf(form, 'circuitId');
  if (circuitId === null) return failure('That circuit could not be found.');
  const read = circuitFormOf(form);
  if (!read.ok) return circuitInvalid(read.fields);
  const league = await circuitLeagueOf(form);
  if (league !== null && typeof league === 'object') return league;
  try {
    await call(guarded.token, 'PUT', `/tournament-circuits/${encodeURIComponent(circuitId)}`, {
      name: read.name,
      description: read.description,
      points: read.points,
      venueLeagueId: league,
    });
  } catch (error) {
    return fromApi(error, 'The circuit could not be saved.');
  }
  revalidateCircuit(circuitId);
  return success(null);
}

/**
 * TASK-248a: `POST /tournament-circuits/:id/stops` — link a division of one of
 * the organizer's tournaments (the choice carries `tournamentId:divisionId`).
 */
export async function addCircuitStop(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const circuitId = idOf(form, 'circuitId');
  if (circuitId === null) return failure('That circuit could not be found.');
  const [tournamentText = '', divisionText = ''] = (field(form, 'stop') ?? '').split(':');
  const tournamentId = IdSchema.safeParse(tournamentText);
  const divisionId = IdSchema.safeParse(divisionText);
  if (!tournamentId.success || !divisionId.success) {
    return invalid(['stop'], 'Choose a division.');
  }
  try {
    await call(
      guarded.token,
      'POST',
      `/tournament-circuits/${encodeURIComponent(circuitId)}/stops`,
      { tournamentId: tournamentId.data, divisionId: divisionId.data },
    );
  } catch (error) {
    return fromApi(error, 'The division could not be linked.');
  }
  revalidateCircuit(circuitId);
  return success(null);
}

/** TASK-248a: `DELETE /tournament-circuits/:id/stops/:stopId` — unlink a stop. */
export async function removeCircuitStop(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const circuitId = idOf(form, 'circuitId');
  const stopId = idOf(form, 'stopId');
  if (circuitId === null || stopId === null) return failure('That stop could not be found.');
  try {
    await call(
      guarded.token,
      'DELETE',
      `/tournament-circuits/${encodeURIComponent(circuitId)}/stops/${encodeURIComponent(stopId)}`,
    );
  } catch (error) {
    return fromApi(error, 'The stop could not be unlinked.');
  }
  revalidateCircuit(circuitId);
  return success(null);
}

/**
 * TASK-248c (q1426): `PUT /tournament-circuits/:id/stops/:stopId/league-week` —
 * name the week of the circuit's venue league a stop is played in, or clear it
 * (the pressed "No league week" button). A `league_week_invalid` refusal
 * travels as `league-week:<problem>` so the form words it; a box that names no
 * week is refused here as the API would (`not_a_week`), before any request.
 */
export async function setCircuitStopWeek(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const circuitId = idOf(form, 'circuitId');
  const stopId = idOf(form, 'stopId');
  if (circuitId === null || stopId === null) return failure('That stop could not be found.');
  const read = leagueWeekFormOf(form);
  if (!read.ok) {
    return failure('Enter a week number.', {
      code: `${LEAGUE_WEEK_CODE_PREFIX}not_a_week`,
      fieldErrors: [{ path: 'week', code: 'invalid', message: 'Enter a week number.' }],
    });
  }
  try {
    await call(
      guarded.token,
      'PUT',
      `/tournament-circuits/${encodeURIComponent(circuitId)}/stops/${encodeURIComponent(stopId)}/league-week`,
      { week: read.week },
    );
  } catch (error) {
    const named = fromApi(error, 'The league week could not be saved.');
    if (!(error instanceof ApiError) || error.denyReason !== 'league_week_invalid') return named;
    return failure(named.message, {
      code: `${LEAGUE_WEEK_CODE_PREFIX}${leagueWeekProblemOf(error.envelope.details?.['problem'])}`,
      fieldErrors: named.fieldErrors,
    });
  }
  revalidateCircuit(circuitId);
  return success(null);
}

function revalidateCircuit(circuitId: string): void {
  revalidatePath(CIRCUITS_PATH);
  revalidatePath(circuitHref(circuitId));
  revalidatePath(circuitManageHref(circuitId));
}

/* ------------------------------------- TASK-248a: offline-score conflicts */

const OfflineResolutionInputSchema = z.object({
  action: z.enum(['apply', 'dismiss']),
  reason: z.string().trim().max(500).optional(),
});

/**
 * TASK-248a (q1402): `POST /tournaments/:id/offline-scores/:scoreId/resolve` —
 * apply a queued score with a reason (a report, ruling or correction, as the
 * match's state takes it) or dismiss it. The pressed button is the action; the
 * Idempotency-Key is the score and the decision, so a retried press is the
 * same decision.
 */
export async function resolveOfflineScore(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const tournamentId = idOf(form, 'tournamentId');
  const scoreId = idOf(form, 'scoreId');
  if (tournamentId === null || scoreId === null) {
    return failure('That queued score could not be found.');
  }
  const parsed = OfflineResolutionInputSchema.safeParse({
    action: field(form, 'decision'),
    reason: field(form, 'reason'),
  });
  if (!parsed.success) return invalid(['reason'], 'Check the highlighted boxes.');
  if (parsed.data.action === 'apply' && parsed.data.reason === undefined) {
    return invalid(['reason'], 'Say why this score replaces the match’s result.');
  }
  try {
    await call(
      guarded.token,
      'POST',
      `${tournamentPath(tournamentId)}/offline-scores/${encodeURIComponent(scoreId)}/resolve`,
      { action: parsed.data.action, reason: parsed.data.reason ?? null },
      `offline-resolve:${scoreId}:${parsed.data.action}`,
    );
  } catch (error) {
    return fromApi(error, 'The queued score could not be settled just now.');
  }
  revalidateTournament(tournamentId);
  return success(null);
}
