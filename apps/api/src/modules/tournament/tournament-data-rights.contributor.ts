/**
 * What `modules/tournament` erases and exports for one person (`AUTH-6`; TASK-244b).
 *
 * ## Erasure
 *
 * An entry is the person's **and** the division's record — once a draw is made,
 * other people's matches name it — so erasure **detaches** rather than deletes:
 *
 * - an invitation still open to them is declined, and the provisional entry it
 *   held is withdrawn;
 * - an entry they are on, in a tournament whose draw is not yet made, is
 *   withdrawn (the place goes back to the waitlist on the division's next touch);
 * - every member row and every entry they captain forgets the account and the
 *   name (`Former player`) and is kept (`retained`);
 * - staff roles are deleted (`removed`);
 * - a tournament they organize is cancelled unless it is already over, and
 *   forgets its organizer (`retained`), because its players' entries hang off it;
 * - the author of a ruleset and the actor on the append-only result and audit
 *   logs are forgotten (the triggers allow exactly that one UPDATE);
 * - TASK-244c: a share of a paid entry forgets its payer and its verifier and
 *   is kept (`retained`) — it is money the ledger also holds. The shares of an
 *   entry withdrawn here, or of a tournament cancelled here, are decided by the
 *   tournament sweep (`undecidedPayments`): refunded in full, or by the
 *   cancellation rule, and the card refunds made through `RefundService`.
 * - TASK-244h: a share they paid for a partner forgets them as its payer
 *   (`paid_by_user_id`); their offline-fee bills are kept (a financial record
 *   the ledger also holds) and forget them as organizer (`retained`); their
 *   standing row is deleted (`removed`). The export lists their bills.
 * - TASK-244i (q1366): a partner they invited **by email** on an entry they
 *   captain loses the sealed address and the token, and the open invitation is
 *   declined (`tournament_email_invitations_forgotten`). The address belongs to
 *   somebody who may have no account; nothing else holds it, and an answered,
 *   lapsed or claimed invitation already forgot it (`answerMember`,
 *   `claimMember`).
 * - TASK-244d: the result log rows they wrote (reports, confirmations,
 *   disputes, rulings, corrections) forget them as actor with the rest of the
 *   log; the match rows carry no account. The export lists the rows they wrote,
 *   with the reason they gave.
 *
 * - TASK-248 (q1400, q1402): a circuit they organize forgets its organizer and
 *   is kept (`retained`) — its players' season hangs off it; a score they queued
 *   offline, or a conflict they resolved, forgets them and is kept beside the
 *   result log it explains. The export lists both.
 *
 * ## Why this module is in `api-worker.module.ts`
 *
 * CLAUDE.md: "a module absent from `api-worker.module.ts` is a module whose rows
 * survive an erasure, silently".
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MyTournamentEntryView, TournamentFeeBillView } from '@jeiger/contracts';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { TournamentStore, type Db } from './tournament.store.js';
import { TournamentFeeBillStore } from './tournament-fee-bill.store.js';
import { TournamentScorecardStore } from './tournament-scorecard.store.js';
import { entryView, feeBillView } from './tournament-views.js';

export const FORMER_PLAYER = 'Former player';

/** Statuses in which a tournament is not over, so erasure cancels it. */
const OPEN_STATUSES = [
  'draft',
  'published',
  'registration_open',
  'registration_closed',
  'draw_locked',
  'live',
];

/** Statuses before the draw, in which a person's entry is withdrawn rather than kept. */
const BEFORE_DRAW = ['published', 'registration_open', 'registration_closed'];

export interface TournamentExport {
  readonly entries: readonly MyTournamentEntryView[];
  readonly organized: readonly {
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly createdAt: string;
  }[];
  readonly staff: readonly { readonly tournamentId: string; readonly role: string }[];
  /** TASK-244h: the offline-fee bills of the tournaments they organize. */
  readonly feeBills: readonly TournamentFeeBillView[];
  /** TASK-244d: the result log rows they wrote (scores reported, confirmed, disputed, ruled). */
  readonly results: readonly {
    readonly matchId: string;
    readonly kind: string;
    readonly outcome: string;
    readonly games: unknown;
    readonly reason: string | null;
    readonly createdAt: string;
  }[];
  /** TASK-248d (q1453): their JEIGER ratings, as stored (JEIGER's own, per sport). */
  readonly ratings: readonly {
    readonly sport: string;
    readonly rating: number;
    readonly rd: number;
    readonly volatility: number;
    readonly matches: number;
    readonly ratedAt: string;
  }[];
  /** TASK-248: the circuits they organize. */
  readonly circuits: readonly {
    readonly id: string;
    readonly name: string;
    readonly createdAt: string;
  }[];
  /** TASK-248: the scores they queued offline, and what became of each. */
  readonly offlineScores: readonly {
    readonly matchId: string;
    readonly status: string;
    readonly report: unknown;
    readonly recordedAt: string;
  }[];
}

type Raw = Record<string, unknown>;

async function countOf(db: Db, sql: string, params: readonly unknown[]): Promise<number> {
  const rows = (await db.query(sql, [...params])) as Raw[];
  return Number(rows[0]?.['n'] ?? 0);
}

@Injectable()
export class TournamentDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: TournamentStore,
    private readonly feeBills: TournamentFeeBillStore,
    private readonly scorecards: TournamentScorecardStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'tournament',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string, now = new Date()): Promise<ErasureOutcome> {
    return this.store.transaction(async (db) => {
      const declined = await countOf(
        db,
        `WITH lapsed AS (
           UPDATE tournament_entry_members SET status = 'declined', responded_at = $2
            WHERE user_id = $1 AND status = 'invited'
            RETURNING entry_id),
         withdrawn AS (
           UPDATE tournament_entries SET admission = 'withdrawn', offer_expires_at = NULL,
                  payment_due_at = NULL,
                  payment = CASE WHEN payment = 'pending' THEN 'failed' ELSE payment END,
                  updated_at = $2
            WHERE id IN (SELECT entry_id FROM lapsed)
              AND admission IN ('pending_partner', 'waitlisted')
            RETURNING id)
         SELECT count(*)::int AS n FROM lapsed`,
        [userId, now],
      );
      const withdrawn = await countOf(
        db,
        `WITH gone AS (
           UPDATE tournament_entries e SET admission = 'withdrawn', offer_expires_at = NULL,
                  payment_due_at = NULL,
                  -- An entry with shares is failed by the sweep's decision; one without is failed here.
                  payment = CASE
                    WHEN e.payment = 'pending' AND NOT EXISTS (
                      SELECT 1 FROM tournament_entry_payments p WHERE p.entry_id = e.id)
                    THEN 'failed' ELSE e.payment END,
                  updated_at = $2
             FROM tournament_divisions d, tournaments t
            WHERE d.id = e.division_id AND t.id = d.tournament_id
              AND t.status = ANY($3::text[])
              AND e.admission IN ('pending_partner', 'pending_payment', 'waitlisted', 'offered',
                                  'confirmed')
              AND EXISTS (SELECT 1 FROM tournament_entry_members m
                           WHERE m.entry_id = e.id AND m.user_id = $1 AND m.status = 'accepted')
            RETURNING e.id)
         SELECT count(*)::int AS n FROM gone`,
        [userId, now, BEFORE_DRAW],
      );
      const emailInvites = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_entry_members
              SET invite_email_encrypted = NULL, invite_email_index = NULL,
                  invite_token_hash = NULL,
                  status = CASE WHEN status = 'invited' THEN 'declined' ELSE status END,
                  responded_at = COALESCE(responded_at, $2)
            WHERE user_id IS NULL
              AND (invite_email_encrypted IS NOT NULL OR invite_token_hash IS NOT NULL)
              AND entry_id IN (SELECT entry_id FROM tournament_entry_members
                                WHERE user_id = $1 AND role = 'captain')
            RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId, now],
      );
      const members = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_entry_members SET user_id = NULL, display_name = $2
            WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId, FORMER_PLAYER],
      );
      const captained = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_entries SET captain_user_id = NULL, display_name = $2, updated_at = now()
            WHERE captain_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId, FORMER_PLAYER],
      );
      const payments = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_entry_payments
              SET payer_user_id = CASE WHEN payer_user_id = $1 THEN NULL ELSE payer_user_id END,
                  verified_by = CASE WHEN verified_by = $1 THEN NULL ELSE verified_by END,
                  paid_by_user_id = CASE WHEN paid_by_user_id = $1 THEN NULL ELSE paid_by_user_id END,
                  updated_at = now()
            WHERE payer_user_id = $1 OR verified_by = $1 OR paid_by_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      const staff = await countOf(
        db,
        `WITH gone AS (DELETE FROM tournament_staff WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM gone`,
        [userId],
      );
      await db.query(`UPDATE tournament_staff SET created_by = NULL WHERE created_by = $1`, [
        userId,
      ]);
      const cancelled = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournaments SET status = 'cancelled', version = version + 1, updated_at = now()
            WHERE organizer_user_id = $1 AND status = ANY($2::text[]) RETURNING id),
         divisions AS (
           UPDATE tournament_divisions SET status = 'cancelled', updated_at = now()
            WHERE tournament_id IN (SELECT id FROM changed) AND status <> 'cancelled'
            RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId, OPEN_STATUSES],
      );
      const organized = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournaments SET organizer_user_id = NULL WHERE organizer_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      const rulesets = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_rulesets SET created_by = NULL WHERE created_by = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      const audit = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_audit SET actor_user_id = NULL WHERE actor_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      const bills = await this.feeBills.forgetOrganizer(db, userId);
      const standings = await this.feeBills.deleteStanding(db, userId);
      const results = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_results SET actor_user_id = NULL WHERE actor_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      // TASK-245b: the tie rubbers this account recorded stand, without its id.
      const rubbers = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_tie_rubbers SET actor_user_id = NULL WHERE actor_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      // TASK-247: the cards and stepladders this account recorded stand, without its id.
      const cards = await this.scorecards.detachRecorder(db, userId);
      // TASK-248: circuits stand without their organizer; queued scores without their sender.
      const circuits = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_circuits SET organizer_user_id = NULL
            WHERE organizer_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      const offline = await countOf(
        db,
        `WITH changed AS (
           UPDATE tournament_offline_scores
              SET user_id = CASE WHEN user_id = $1 THEN NULL ELSE user_id END,
                  resolved_by = CASE WHEN resolved_by = $1 THEN NULL ELSE resolved_by END
            WHERE user_id = $1 OR resolved_by = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      // TASK-248d (q1453): the JEIGER rating is about the person alone, so it goes.
      const ratings = await countOf(
        db,
        `WITH gone AS (DELETE FROM tournament_ratings WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM gone`,
        [userId],
      );
      return {
        removed: {
          tournament_ratings: ratings,
          tournament_staff: staff,
          tournament_organizer_standings: standings,
          tournament_email_invitations_forgotten: emailInvites,
        },
        retained: {
          tournament_entry_members: members,
          tournament_entry_payments: payments,
          tournament_entries: captained,
          tournament_entries_withdrawn: withdrawn,
          tournament_invitations_declined: declined,
          tournaments: organized,
          tournaments_cancelled: cancelled,
          tournament_rulesets: rulesets,
          tournament_audit: audit,
          tournament_results: results,
          tournament_tie_rubbers: rubbers,
          tournament_fee_bills: bills,
          tournament_scorecards: cards,
          tournament_circuits: circuits,
          tournament_offline_scores: offline,
        },
      };
    });
  }

  async exportFor(userId: string): Promise<TournamentExport> {
    const db = this.store.pool;
    const rows = await this.store.entriesOfMember(db, userId);
    const ids = rows.map((row) => row.entry.id);
    const [members, payments] = await Promise.all([
      this.store.membersOf(db, ids),
      this.store.paymentsOf(db, ids),
    ]);
    const organized = await this.store.tournamentsOrganizedBy(db, userId);
    const bills = await this.feeBills.billsOf(db, userId);
    const staff = (await db.query(
      `SELECT tournament_id, role FROM tournament_staff WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    )) as Raw[];
    const results = (await db.query(
      `SELECT match_id, kind, outcome, games, reason, created_at FROM tournament_results
        WHERE actor_user_id = $1 ORDER BY created_at, id`,
      [userId],
    )) as Raw[];
    const circuits = (await db.query(
      `SELECT id, name, created_at FROM tournament_circuits
        WHERE organizer_user_id = $1 ORDER BY created_at, id`,
      [userId],
    )) as Raw[];
    const offline = (await db.query(
      `SELECT match_id, status, report, recorded_at FROM tournament_offline_scores
        WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    )) as Raw[];
    const ratings = (await db.query(
      `SELECT sport, rating, rd, volatility, matches, rated_at FROM tournament_ratings
        WHERE user_id = $1 ORDER BY sport`,
      [userId],
    )) as Raw[];
    return {
      ratings: ratings.map((row) => ({
        sport: String(row['sport']),
        rating: Number(row['rating']),
        rd: Number(row['rd']),
        volatility: Number(row['volatility']),
        matches: Number(row['matches']),
        ratedAt: new Date(row['rated_at'] as string | Date).toISOString(),
      })),
      circuits: circuits.map((row) => ({
        id: String(row['id']),
        name: String(row['name']),
        createdAt: new Date(row['created_at'] as string | Date).toISOString(),
      })),
      offlineScores: offline.map((row) => ({
        matchId: String(row['match_id']),
        status: String(row['status']),
        report: row['report'] ?? null,
        recordedAt: new Date(row['recorded_at'] as string | Date).toISOString(),
      })),
      entries: rows.map((row) => ({
        entry: entryView(row.entry, members, row.tournamentId, payments),
        tournamentTitle: row.tournamentTitle,
        tournamentStatus: row.tournamentStatus,
        divisionName: row.divisionName,
      })),
      organized: organized.map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
      staff: staff.map((row) => ({
        tournamentId: String(row['tournament_id']),
        role: String(row['role']),
      })),
      feeBills: bills.map(feeBillView),
      results: results.map((row) => ({
        matchId: String(row['match_id']),
        kind: String(row['kind']),
        outcome: String(row['outcome']),
        games: row['games'] ?? [],
        reason:
          row['reason'] === null || row['reason'] === undefined ? null : String(row['reason']),
        createdAt: new Date(row['created_at'] as string | Date).toISOString(),
      })),
    };
  }
}
