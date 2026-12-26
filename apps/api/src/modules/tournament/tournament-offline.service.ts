/**
 * Offline score replay and its reconciliation (`TRN-6`, `TRN-7`; TASK-248, PDD
 * §8.14 "Offline scoring", PRD §12 q1402).
 *
 * **Replay.** A phone sends the scores it queued without a connection, each
 * with its client id, the result and entries the match showed (`seenResultId`), and
 * the report. Each item is answered on its own, in order:
 *
 * - a client id already received answers what it answered then (the row's
 *   status) and records nothing — the replay is idempotent;
 * - otherwise, under the match's write lock (`reportOffline`), the pure
 *   `offlineScoreVerdict` compares the item with the match **as it stands**
 *   and the item is stored with what became of it: `applied` (reported in the
 *   same transaction, so the other side confirms it as usual), `matched` (the
 *   match already holds that result) or `conflict` (kept for the organizer);
 * - a refusal (an illegal score, not a player of the match, the tournament not
 *   being played) rolls the transaction back, stores nothing and is answered
 *   `refused` with its code.
 *
 * **Reconciliation.** The organizer or a director lists the conflicts and
 * either **dismisses** one (the match keeps what it holds) or **applies** it
 * with a reason — through the act the match's state already takes: a report
 * while nothing is recorded, a ruling while a result waits or is disputed, a
 * correction once it is final (whose own rule asks for a ruling when a later
 * match has started). A conflict whose entries are no longer the match's is
 * never applied: its sides name other entries. Every resolution is a
 * `tournament_audit` row (`offline_score_resolved`).
 *
 * The routes carry no `@Requires()`: scoring is no tier's capability (q543)
 * and the organizer passes the completion grant, the scoring routes' reasoning.
 * The replay is gated by the `tournaments_offline_scoring` flag.
 */

import { Injectable } from '@nestjs/common';
import {
  TOURNAMENT_MATCH_UNSTARTED,
  offlineScoreVerdict,
  type OfflineScoreVerdict,
  type TournamentOfflineReplayView,
  type TournamentOfflineResolution,
  type TournamentOfflineScoreBatch,
  type TournamentOfflineScoreItem,
  type TournamentOfflineScoreResult,
  type TournamentOfflineScoreStatus,
  type TournamentOfflineScoreView,
} from '@jeiger/contracts';

import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db } from './tournament.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentMatchService } from './tournament-match.service.js';
import { TournamentMatchStore } from './tournament-match.store.js';
import { TournamentOfflineStore, type OfflineScoreRow } from './tournament-offline.store.js';
import { assertTournamentDirector } from './tournament-swiss.service.js';

/** What a stored row answers a second replay of its client id with. */
function replayedStatus(status: TournamentOfflineScoreStatus): 'applied' | 'matched' | 'conflict' {
  return status === 'applied' || status === 'matched' ? status : 'conflict';
}

@Injectable()
export class TournamentOfflineScoreService {
  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchStore,
    private readonly scores: TournamentOfflineStore,
    private readonly matchService: TournamentMatchService,
    private readonly gate: TournamentGate,
  ) {}

  /** Replays a phone's queue (see the file's comment). */
  async replay(
    actor: TournamentActor,
    tournamentId: string,
    batch: TournamentOfflineScoreBatch,
    now = new Date(),
  ): Promise<TournamentOfflineReplayView> {
    await this.gate.assertFeatureOn(actor, 'tournaments_offline_scoring');
    const results: TournamentOfflineScoreResult[] = [];
    for (const item of batch.items) {
      // oxlint-disable-next-line no-await-in-loop -- in the order the phone queued them
      results.push(await this.replayOne(actor, tournamentId, item, now));
    }
    return { results };
  }

  /** A tournament's queued items as the organizer reconciles them (conflicts by default). */
  async list(
    actor: TournamentActor,
    tournamentId: string,
    status: TournamentOfflineScoreStatus | null,
  ): Promise<TournamentOfflineScoreView[]> {
    const db = this.store.pool;
    await this.assertDirector(db, actor, tournamentId);
    const rows = await this.scores.scoresOf(db, tournamentId, status);
    return this.views(db, rows);
  }

  /** Applies or dismisses one conflict (see the file's comment). */
  async resolve(
    actor: TournamentActor,
    tournamentId: string,
    scoreId: string,
    resolution: TournamentOfflineResolution,
    now = new Date(),
  ): Promise<TournamentOfflineScoreView> {
    const db = this.store.pool;
    await this.assertDirector(db, actor, tournamentId);
    const score = await this.scores.scoreById(db, tournamentId, scoreId);
    if (score === null) {
      throw new TournamentRejectedError('not_found', 'No such queued score.');
    }
    if (score.status !== 'conflict') {
      throw new TournamentRejectedError('offline_score_closed', 'This score is already settled.', {
        status: score.status,
      });
    }
    if (resolution.action === 'apply') {
      if (resolution.reason === null) {
        throw new TournamentRejectedError(
          'invalid_offline_score',
          'Say why the queued score replaces what the match holds.',
          { field: 'reason' },
        );
      }
      await this.apply(actor, tournamentId, score, resolution.reason, now);
    }
    const closed = await this.store.transaction(async (tx) => {
      const row = await this.scores.closeScore(
        tx,
        score.id,
        resolution.action === 'apply' ? 'resolved' : 'dismissed',
        actor.userId,
        now,
      );
      if (row === null) {
        throw new TournamentRejectedError('offline_score_closed', 'This score is already settled.');
      }
      await this.store.insertAudit(tx, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'offline_score_resolved',
        reason: resolution.reason,
        detail: { scoreId: score.id, matchId: score.matchId, action: resolution.action },
      });
      return row;
    });
    const [view] = await this.views(db, [closed]);
    if (view === undefined) throw new TournamentRejectedError('not_found', 'No such queued score.');
    return view;
  }

  /* -------------------------------------------------------------- helpers */

  private async replayOne(
    actor: TournamentActor,
    tournamentId: string,
    item: TournamentOfflineScoreItem,
    now: Date,
  ): Promise<TournamentOfflineScoreResult> {
    const seen = await this.scores.scoreByClientId(this.scores.pool, item.clientId);
    if (seen !== null) return this.answerSeen(actor, tournamentId, item, seen, now);
    // Written by `decide` inside the transaction (a holder, so the compiler sees the writes).
    const decision: { verdict: OfflineScoreVerdict | null; duplicate: boolean } = {
      verdict: null,
      duplicate: false,
    };
    try {
      const match = await this.matchService.reportOffline(
        actor,
        tournamentId,
        item.matchId,
        item.report,
        async (db, row) => {
          const decided = offlineScoreVerdict(item, row);
          const stored = await this.scores.insertScore(db, {
            tournamentId,
            matchId: item.matchId,
            clientId: item.clientId,
            userId: actor.userId,
            seenResultId: item.seenResultId,
            entryA: item.entryA,
            entryB: item.entryB,
            report: item.report,
            recordedAt: new Date(item.recordedAt),
            status: decided.kind === 'apply' ? 'applied' : decided.kind,
            conflict: decided.kind === 'conflict' ? decided.reason : null,
          });
          if (stored === null) {
            // A copy of this item raced in first: answer what it became.
            decision.duplicate = true;
            return false;
          }
          decision.verdict = decided;
          return decided.kind === 'apply';
        },
        now,
      );
      if (decision.duplicate) {
        const raced = await this.scores.scoreByClientId(this.scores.pool, item.clientId);
        if (raced !== null) return this.answerSeen(actor, tournamentId, item, raced, now);
      }
      const decided: OfflineScoreVerdict = decision.verdict ?? { kind: 'apply' };
      return {
        clientId: item.clientId,
        status: decided.kind === 'apply' ? 'applied' : decided.kind,
        conflict: decided.kind === 'conflict' ? decided.reason : null,
        error: null,
        match,
      };
    } catch (error) {
      if (!(error instanceof TournamentRejectedError)) throw error;
      return {
        clientId: item.clientId,
        status: 'refused',
        conflict: null,
        error: error.reason,
        match: null,
      };
    }
  }

  /** A client id already received: what it became, for the same sender and tournament only. */
  private async answerSeen(
    actor: TournamentActor,
    tournamentId: string,
    item: TournamentOfflineScoreItem,
    seen: OfflineScoreRow,
    now: Date,
  ): Promise<TournamentOfflineScoreResult> {
    if (seen.userId !== actor.userId || seen.tournamentId !== tournamentId) {
      return {
        clientId: item.clientId,
        status: 'refused',
        conflict: null,
        error: 'not_found',
        match: null,
      };
    }
    let match: TournamentOfflineScoreResult['match'] = null;
    try {
      match = await this.matchService.matchView(actor, tournamentId, seen.matchId, now);
    } catch (error) {
      if (!(error instanceof TournamentRejectedError)) throw error;
    }
    return {
      clientId: item.clientId,
      status: replayedStatus(seen.status),
      conflict: seen.conflict,
      error: null,
      match,
    };
  }

  /** Puts a conflict's score on its match through the act the match's state takes. */
  private async apply(
    actor: TournamentActor,
    tournamentId: string,
    score: OfflineScoreRow,
    reason: string,
    now: Date,
  ): Promise<void> {
    const match = await this.matches.matchById(this.matches.pool, tournamentId, score.matchId);
    if (match === null) throw new TournamentRejectedError('not_found', 'No such match.');
    if (match.entryA !== score.entryA || match.entryB !== score.entryB || match.status === 'void') {
      throw new TournamentRejectedError(
        'transition',
        'The match no longer has the entries this score was entered for.',
        { status: match.status, matchId: match.id },
      );
    }
    if (match.status === 'awaiting_confirmation' || match.status === 'disputed') {
      await this.matchService.rule(actor, tournamentId, match.id, score.report, reason, now);
    } else if (match.status === 'final') {
      await this.matchService.correct(actor, tournamentId, match.id, score.report, reason, now);
    } else if (
      TOURNAMENT_MATCH_UNSTARTED.has(match.status) ||
      match.status === 'called' ||
      match.status === 'in_progress'
    ) {
      await this.matchService.report(actor, tournamentId, match.id, score.report, now);
    } else {
      throw new TournamentRejectedError('transition', 'The match cannot take this score now.', {
        status: match.status,
        matchId: match.id,
      });
    }
  }

  private async assertDirector(
    db: Db,
    actor: TournamentActor,
    tournamentId: string,
  ): Promise<void> {
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') {
      throw new TournamentRejectedError('not_found', 'No such tournament.');
    }
    await assertTournamentDirector(this.store, this.gate, db, actor, tournament);
  }

  private async views(
    db: Db,
    rows: readonly OfflineScoreRow[],
  ): Promise<TournamentOfflineScoreView[]> {
    const entryIds = [...new Set(rows.flatMap((row) => [row.entryA, row.entryB]))];
    const members = await this.store.membersOf(db, entryIds);
    return rows.map((row) => {
      const member = members.find(
        (candidate) =>
          candidate.userId !== null &&
          candidate.userId === row.userId &&
          (candidate.entryId === row.entryA || candidate.entryId === row.entryB),
      );
      return {
        id: row.id,
        clientId: row.clientId,
        matchId: row.matchId,
        status: row.status,
        conflict: row.conflict,
        seenResultId: row.seenResultId,
        report: row.report,
        recordedAt: row.recordedAt.toISOString(),
        submittedBy: row.userId === null ? 'Former player' : (member?.displayName ?? 'Staff'),
        createdAt: row.createdAt.toISOString(),
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
      };
    });
  }
}
