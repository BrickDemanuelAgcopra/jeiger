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
  TournamentBrowsePageSchema,
  TournamentEntryViewSchema,
  TournamentGolfMatchCardViewSchema,
  TournamentLeaderboardViewSchema,
  TournamentRotatingViewSchema,
  TournamentSwissViewSchema,
  TournamentTieViewSchema,
  type TournamentTieRubberInput,
  type TournamentTieView,
  type TournamentRotatingView,
  type TournamentSwissView,
  TournamentMatchDetailViewSchema,
  TournamentOfflineReplayViewSchema,
  TournamentPublicEntryViewSchema,
  TournamentScorecardViewSchema,
  TournamentScorecardsViewSchema,
  TournamentStageViewSchema,
  TournamentViewSchema,
  type MyTournamentEntryView,
  type TournamentBrowsePage,
  type TournamentEntryView,
  type TournamentGolfMatchCardInput,
  type TournamentGolfMatchCardView,
  type TournamentLeaderboardView,
  type TournamentMatchDetailView,
  type TournamentOfflineReplayView,
  type TournamentOfflineScoreItem,
  type TournamentScorecardInput,
  type TournamentScorecardView,
  type TournamentScorecardsView,
  type TournamentRosterRole,
  type TournamentSport,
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

/**
 * `GET /tournaments` — TASK-244i (`TRN-9`, PRD §12 q1365): published
 * tournaments whose sport is on for me, soonest first. `open` narrows to those
 * taking entries; `cursor` is the previous page's `nextCursor`.
 */
export async function browseTournaments(
  filter: {
    readonly sport?: TournamentSport;
    readonly open?: boolean;
    readonly cursor?: string;
    readonly limit?: number;
  } = {},
): Promise<Read<TournamentBrowsePage>> {
  const query = new URLSearchParams();
  if (filter.sport !== undefined) query.set('sport', filter.sport);
  if (filter.open === true) query.set('open', 'true');
  if (filter.cursor !== undefined) query.set('cursor', filter.cursor);
  if (filter.limit !== undefined) query.set('limit', String(filter.limit));
  const qs = query.toString();
  return read(qs.length === 0 ? '/tournaments' : `/tournaments?${qs}`, TournamentBrowsePageSchema);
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

/** Who a doubles captain names: a friend by account, or anybody by email (TASK-244i, q1366). */
export type TournamentPartner =
  | { readonly kind: 'account'; readonly userId: string }
  | { readonly kind: 'email'; readonly email: string };

/** TASK-246 (q1383): a team registers under its name; its roster is invited afterwards. */
export interface TournamentTeam {
  readonly kind: 'team';
  readonly teamName: string;
}

/**
 * `POST …/divisions/:divisionId/entries` — enter a division. A doubles entry
 * names its partner by account or, since TASK-244i, by email (the API emails
 * them a single-use link); TASK-246, a team names itself. The key is the
 * decision's (division + partner or team name), minted by the screen and
 * reused on a retry.
 */
export async function registerForDivision(
  tournamentId: string,
  divisionId: string,
  partner: TournamentPartner | TournamentTeam | null,
  idempotencyKey: string,
): Promise<TournamentEntryView> {
  return api(
    {
      method: 'POST',
      path: `${base(tournamentId)}/divisions/${encodeURIComponent(divisionId)}/entries`,
      body:
        partner === null
          ? {}
          : partner.kind === 'team'
            ? { teamName: partner.teamName }
            : partner.kind === 'account'
              ? { partnerUserId: partner.userId }
              : { partnerEmail: partner.email },
      idempotencyKey,
    },
    TournamentEntryViewSchema,
  );
}

/**
 * `POST /tournaments/:id/invitations/claim` — TASK-244i (q1366): the signed-in
 * person takes the partner place an emailed link offered, with the link's
 * token. Single use: a second claim of the same token is a 404.
 */
export async function claimPartnerInvitation(
  tournamentId: string,
  token: string,
  idempotencyKey: string,
): Promise<TournamentEntryView> {
  return api(
    {
      method: 'POST',
      path: `${base(tournamentId)}/invitations/claim`,
      body: { token },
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

/* ---------------------------------------------------------- rosters (TASK-246) */

/**
 * `POST …/entries/:entryId/roster` — the captain invites a player or a coach by
 * account (q1383). The key is the decision's (entry + account + role), minted by
 * the screen and reused on a retry.
 */
export async function inviteToRoster(
  tournamentId: string,
  entryId: string,
  userId: string,
  role: TournamentRosterRole,
  idempotencyKey: string,
): Promise<TournamentEntryView> {
  return api(
    {
      method: 'POST',
      path: entryPath(tournamentId, entryId, 'roster'),
      body: { userId, role },
      idempotencyKey,
    },
    TournamentEntryViewSchema,
  );
}

/** `POST …/entries/:entryId/roster/{accept,decline}` — the invitee answers. */
export async function answerRosterInvite(
  tournamentId: string,
  entryId: string,
  accept: boolean,
): Promise<TournamentEntryView> {
  return api(
    {
      method: 'POST',
      path: entryPath(tournamentId, entryId, accept ? 'roster/accept' : 'roster/decline'),
      body: {},
    },
    TournamentEntryViewSchema,
  );
}

/**
 * `DELETE …/entries/:entryId/roster/:userId` — the captain removes a member, or
 * a member leaves (their own account).
 */
export async function removeFromRoster(
  tournamentId: string,
  entryId: string,
  userId: string,
): Promise<TournamentEntryView> {
  return api(
    {
      method: 'DELETE',
      path: entryPath(tournamentId, entryId, `roster/${encodeURIComponent(userId)}`),
    },
    TournamentEntryViewSchema,
  );
}

/* ------------------------------------------------- golf and bowling (TASK-247) */

const divisionPath = (tournamentId: string, divisionId: string): string =>
  `${base(tournamentId)}/divisions/${encodeURIComponent(divisionId)}`;

/** `GET …/divisions/:divisionId/leaderboard` — a golf or bowling division's boards (public). */
export async function divisionLeaderboard(
  tournamentId: string,
  divisionId: string,
): Promise<Read<TournamentLeaderboardView>> {
  return read(
    `${divisionPath(tournamentId, divisionId)}/leaderboard`,
    TournamentLeaderboardViewSchema,
  );
}

/** `GET …/divisions/:divisionId/scorecards` — the cards a player of the division may read. */
export async function divisionScorecards(
  tournamentId: string,
  divisionId: string,
): Promise<Read<TournamentScorecardsView>> {
  return read(
    `${divisionPath(tournamentId, divisionId)}/scorecards`,
    TournamentScorecardsViewSchema,
  );
}

/**
 * `PUT …/scorecards/:entryId/rounds/:round` — a player records their card from
 * the version they read; a card that moved since is refused `scorecard_stale`.
 */
export async function recordScorecard(
  tournamentId: string,
  divisionId: string,
  entryId: string,
  round: number,
  input: TournamentScorecardInput,
): Promise<TournamentScorecardView> {
  return api(
    {
      method: 'PUT',
      path: `${divisionPath(tournamentId, divisionId)}/scorecards/${encodeURIComponent(entryId)}/rounds/${String(round)}`,
      body: input,
    },
    TournamentScorecardViewSchema,
  );
}

/**
 * TASK-247b (q1408): `GET /tournaments/:id/matches/:matchId/golf-card` — a golf
 * match-play match's card, for staff and either side's players.
 */
export async function golfMatchCard(
  tournamentId: string,
  matchId: string,
): Promise<Read<TournamentGolfMatchCardView>> {
  return read(
    `${base(tournamentId)}/matches/${encodeURIComponent(matchId)}/golf-card`,
    TournamentGolfMatchCardViewSchema,
  );
}

/**
 * TASK-247c (q1418): `PUT /tournaments/:id/matches/:matchId/golf-card` — the
 * whole card from the version read; a card that moved since is refused
 * `scorecard_stale`, and a card that decides the match reports its result with
 * it (the other side confirms it as any score).
 */
export async function recordGolfMatchCard(
  tournamentId: string,
  matchId: string,
  input: TournamentGolfMatchCardInput,
): Promise<TournamentGolfMatchCardView> {
  return api(
    {
      method: 'PUT',
      path: `${base(tournamentId)}/matches/${encodeURIComponent(matchId)}/golf-card`,
      body: input,
    },
    TournamentGolfMatchCardViewSchema,
  );
}

/**
 * TASK-245b (q1441): `GET /tournaments/:id/matches/:matchId/tie` — a table
 * tennis team tie, its rubbers in order and how it stands (staff and both teams).
 */
export async function teamTie(
  tournamentId: string,
  matchId: string,
): Promise<Read<TournamentTieView>> {
  return read(
    `${base(tournamentId)}/matches/${encodeURIComponent(matchId)}/tie`,
    TournamentTieViewSchema,
  );
}

/**
 * TASK-245b (q1441): `POST …/matches/:matchId/tie/rubbers` — the next rubber;
 * the one that decides the tie reports its result (the other team confirms it).
 */
export async function recordTieRubber(
  tournamentId: string,
  matchId: string,
  input: TournamentTieRubberInput,
): Promise<TournamentTieView> {
  return api(
    {
      method: 'POST',
      path: `${base(tournamentId)}/matches/${encodeURIComponent(matchId)}/tie/rubbers`,
      body: input,
    },
    TournamentTieViewSchema,
  );
}

/* ----------------------------------- Swiss and rotating partners (TASK-248a) */

/** `GET …/divisions/:divisionId/swiss` — a Swiss division's standings with tie-breaks (public). */
export async function divisionSwiss(
  tournamentId: string,
  divisionId: string,
): Promise<Read<TournamentSwissView>> {
  return read(`${divisionPath(tournamentId, divisionId)}/swiss`, TournamentSwissViewSchema);
}

/** `GET …/divisions/:divisionId/rotating` — rounds of four and individual standings (public). */
export async function divisionRotating(
  tournamentId: string,
  divisionId: string,
): Promise<Read<TournamentRotatingView>> {
  return read(`${divisionPath(tournamentId, divisionId)}/rotating`, TournamentRotatingViewSchema);
}

/* ------------------------------------------------- offline scores (TASK-248) */

/** `GET /tournaments/:id/matches` — the viewer's own matches (staff: every match). */
export async function myMatches(
  tournamentId: string,
): Promise<Read<readonly TournamentMatchDetailView[]>> {
  return read(`${base(tournamentId)}/matches`, z.array(TournamentMatchDetailViewSchema));
}

/**
 * `POST /tournaments/:id/offline-scores` — replay the scores queued on this
 * phone. Each item is answered on its own (applied, matched, a conflict kept
 * for the organizer, or refused); a replay of an item already received
 * records nothing (its client id), so a retry after a lost answer is safe.
 */
export async function replayOfflineScores(
  tournamentId: string,
  items: readonly TournamentOfflineScoreItem[],
): Promise<TournamentOfflineReplayView> {
  return api(
    { method: 'POST', path: `${base(tournamentId)}/offline-scores`, body: { items } },
    TournamentOfflineReplayViewSchema,
  );
}
