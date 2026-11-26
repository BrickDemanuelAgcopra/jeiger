/**
 * Tournaments, as a player reads and answers them on the phone (`TRN-1`,
 * `TRN-4`, `TRN-9`; TASK-244g, PDD §8.14). The organizer's console stays on the
 * web (q657); nothing here creates, publishes or runs a tournament.
 *
 * Every response is parsed with the `.strict()` view `@jeiger/contracts`
 * answers with (`tournament-records.ts`), never cast. Reads follow P72's
 * `Read<T>`: a 404 is `null` — a draft, a switched-off sport or no such
 * tournament, which the API deliberately answers alike — and a 403/409 is a
 * `Refused` keeping its step. Writes throw the `ApiError` a screen turns into a
 * sentence (`tournamentProblemOf`).
 *
 * The public reads go out **with** the session when there is one: the
 * `tournaments` flag and the sport's are evaluated in the caller's own context,
 * and an anonymous evaluation resolves a `beta` or targeted flag off.
 */

import {
  MyTournamentEntryViewSchema,
  TournamentEntryViewSchema,
  TournamentPublicEntryViewSchema,
  TournamentStageViewSchema,
  TournamentViewSchema,
  type MyTournamentEntryView,
  type TournamentEntryView,
  type TournamentPublicEntryView,
  type TournamentStageView,
  type TournamentView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, ApiError } from './client';
import { isRefused, type Read } from './refusal';

async function read<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    return await api({ path }, schema);
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (caught.status === 404 || caught.status === 400) return null;
    if (caught.status === 403 || caught.status === 409 || caught.status === 503) {
      return {
        refused: true,
        status: caught.status,
        reason: caught.denyReason,
        message: caught.message,
      };
    }
    throw caught;
  }
}

const base = (tournamentId: string): string => `/tournaments/${encodeURIComponent(tournamentId)}`;
const entryPath = (tournamentId: string, entryId: string, act: string): string =>
  `${base(tournamentId)}/entries/${encodeURIComponent(entryId)}/${act}`;

/* ------------------------------------------------------------------ reads */

/** `GET /tournaments/:id` — a published tournament and its divisions. */
export async function tournament(tournamentId: string): Promise<Read<TournamentView>> {
  return read(base(tournamentId), TournamentViewSchema);
}

/** `GET …/divisions/:divisionId/entries` — names and standing only, nobody's account. */
export async function divisionEntries(
  tournamentId: string,
  divisionId: string,
): Promise<readonly TournamentPublicEntryView[]> {
  return api(
    { path: `${base(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/entries` },
    z.array(TournamentPublicEntryViewSchema),
  );
}

/** `GET …/divisions/:divisionId/draw` — the locked draw's stages (empty before the lock). */
export async function divisionDraw(
  tournamentId: string,
  divisionId: string,
): Promise<readonly TournamentStageView[]> {
  return api(
    { path: `${base(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/draw` },
    z.array(TournamentStageViewSchema),
  );
}

/** `GET /me/tournament-entries` — every entry I am on, invitations included. */
export async function myTournamentEntries(): Promise<Read<readonly MyTournamentEntryView[]>> {
  return read('/me/tournament-entries', z.array(MyTournamentEntryViewSchema));
}

/** `GET /me/tournaments` — the tournaments I organize (managed on the web, q657). */
export async function myOrganizedTournaments(): Promise<Read<readonly TournamentView[]>> {
  const page = await read(
    '/me/tournaments',
    z.object({ items: z.array(TournamentViewSchema), total: z.int().min(0) }).strict(),
  );
  return page === null || isRefused(page) ? page : page.items;
}

/* ----------------------------------------------------------------- writes */

/**
 * `POST …/divisions/:divisionId/entries` — enter a division. A doubles entry
 * names its partner by account; the key is the decision's (division + partner),
 * minted by the screen and reused on a retry.
 */
export async function registerForDivision(
  tournamentId: string,
  divisionId: string,
  partnerUserId: string | null,
  idempotencyKey: string,
): Promise<TournamentEntryView> {
  return api(
    {
      method: 'POST',
      path: `${base(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/entries`,
      body: partnerUserId === null ? {} : { partnerUserId },
      idempotencyKey,
    },
    TournamentEntryViewSchema,
  );
}

/** `POST …/entries/:entryId/partner/accept`. */
export async function acceptPartnerInvite(
  tournamentId: string,
  entryId: string,
): Promise<TournamentEntryView> {
  return api(
    { method: 'POST', path: entryPath(tournamentId, entryId, 'partner/accept'), body: {} },
    TournamentEntryViewSchema,
  );
}

/** `POST …/entries/:entryId/partner/decline` — the entry is withdrawn. */
export async function declinePartnerInvite(
  tournamentId: string,
  entryId: string,
): Promise<TournamentEntryView> {
  return api(
    { method: 'POST', path: entryPath(tournamentId, entryId, 'partner/decline'), body: {} },
    TournamentEntryViewSchema,
  );
}

/** `POST …/entries/:entryId/offer/accept` — take the place the waitlist offered. */
export async function acceptWaitlistOffer(
  tournamentId: string,
  entryId: string,
): Promise<TournamentEntryView> {
  return api(
    { method: 'POST', path: entryPath(tournamentId, entryId, 'offer/accept'), body: {} },
    TournamentEntryViewSchema,
  );
}

/** `POST …/entries/:entryId/withdraw` — the place goes to the waitlist. */
export async function withdrawEntry(
  tournamentId: string,
  entryId: string,
): Promise<TournamentEntryView> {
  return api(
    { method: 'POST', path: entryPath(tournamentId, entryId, 'withdraw'), body: {} },
    TournamentEntryViewSchema,
  );
}
