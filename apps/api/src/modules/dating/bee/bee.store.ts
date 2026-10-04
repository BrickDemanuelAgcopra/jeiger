/**
 * Every read and write of Bee's four tables (P105b · `DATE-7`; ADR-161).
 * Nothing outside `bee/` calls it.
 *
 * Parameterised SQL rather than entities, the `ExperimentsStore` shape: the
 * rows are small and jsonb-heavy, and the writes that matter are single
 * statements whose guards are the rules — a day's draw is claimed once
 * (`ON CONFLICT DO NOTHING RETURNING`), a pair is proposed once, an answer to
 * a proposal is written under the row lock. Every `UPDATE … RETURNING` goes
 * through a CTE, because `manager.query` hands back `[rows, affected]` for a
 * bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  BeeAnswerValue,
  BeeDecision,
  BeeOption,
  BeeQuestionKind,
  BeeQuestionState,
  BeeRanker,
  BeeStoredProposalStatus,
} from '@jeiger/contracts';

export interface BeeQuestionRow {
  readonly key: string;
  readonly kind: BeeQuestionKind;
  readonly prompt: Readonly<Record<string, string>>;
  readonly options: readonly BeeOption[];
  readonly required: boolean;
  readonly position: number;
  readonly state: BeeQuestionState;
  readonly publishedAt: Date | null;
  readonly retiredAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BeeQuestionFields {
  readonly kind: BeeQuestionKind;
  readonly prompt: Readonly<Record<string, string>>;
  readonly options: readonly BeeOption[];
  readonly required: boolean;
  readonly position: number;
}

export interface BeeAnswerRow {
  readonly questionKey: string;
  readonly value: BeeAnswerValue;
  readonly answeredAt: Date;
}

export interface BeeProposalRow {
  readonly id: string;
  readonly userA: string;
  readonly userB: string;
  readonly proposedFor: string;
  readonly day: string;
  readonly decisionA: BeeDecision;
  readonly decisionB: BeeDecision;
  readonly status: BeeStoredProposalStatus;
  readonly rankedBy: BeeRanker;
  readonly reason: string | null;
  readonly matchId: string | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewBeeProposal {
  readonly userA: string;
  readonly userB: string;
  readonly proposedFor: string;
  readonly day: string;
  readonly rankedBy: BeeRanker;
  readonly reason: string | null;
  readonly expiresAt: Date;
}

export interface BeeProposalCounts {
  readonly open: number;
  readonly matched: number;
  readonly declined: number;
  readonly expired: number;
  readonly byModel: number;
  readonly byAnswers: number;
}

const QUESTION_COLUMNS = `key, kind, prompt_json, options_json, required, position, state,
  published_at, retired_at, created_at, updated_at`;

const PROPOSAL_COLUMNS = `id, user_a, user_b, proposed_for, to_char(day, 'YYYY-MM-DD') AS day,
  decision_a, decision_b, status, ranked_by, reason, match_id, expires_at, created_at, updated_at`;

interface QuestionRecord {
  key: string;
  kind: BeeQuestionKind;
  prompt_json: Record<string, string>;
  options_json: BeeOption[];
  required: boolean;
  position: number;
  state: BeeQuestionState;
  published_at: Date | null;
  retired_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ProposalRecord {
  id: string;
  user_a: string;
  user_b: string;
  proposed_for: string;
  day: string;
  decision_a: BeeDecision;
  decision_b: BeeDecision;
  status: BeeStoredProposalStatus;
  ranked_by: BeeRanker;
  reason: string | null;
  match_id: string | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

const toQuestion = (record: QuestionRecord): BeeQuestionRow => ({
  key: record.key,
  kind: record.kind,
  prompt: record.prompt_json,
  options: record.options_json,
  required: record.required,
  position: record.position,
  state: record.state,
  publishedAt: record.published_at,
  retiredAt: record.retired_at,
  createdAt: record.created_at,
  updatedAt: record.updated_at,
});

const toProposal = (record: ProposalRecord): BeeProposalRow => ({
  id: record.id,
  userA: record.user_a,
  userB: record.user_b,
  proposedFor: record.proposed_for,
  day: record.day,
  decisionA: record.decision_a,
  decisionB: record.decision_b,
  status: record.status,
  rankedBy: record.ranked_by,
  reason: record.reason,
  matchId: record.match_id,
  expiresAt: record.expires_at,
  createdAt: record.created_at,
  updatedAt: record.updated_at,
});

@Injectable()
export class BeeStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private runner(manager?: EntityManager): DataSource | EntityManager {
    return manager ?? this.dataSource;
  }

  /* ------------------------------------------------------------- questions */

  async questions(states?: readonly BeeQuestionState[]): Promise<BeeQuestionRow[]> {
    const rows: QuestionRecord[] =
      states === undefined
        ? await this.dataSource.query(
            `SELECT ${QUESTION_COLUMNS} FROM bee_questions ORDER BY position, key`,
          )
        : await this.dataSource.query(
            `SELECT ${QUESTION_COLUMNS} FROM bee_questions WHERE state = ANY($1)
             ORDER BY position, key`,
            [states],
          );
    return rows.map(toQuestion);
  }

  async question(key: string, manager?: EntityManager): Promise<BeeQuestionRow | null> {
    const rows: QuestionRecord[] = await this.runner(manager).query(
      `SELECT ${QUESTION_COLUMNS} FROM bee_questions WHERE key = $1
       ${manager === undefined ? '' : 'FOR UPDATE'}`,
      [key],
    );
    return rows[0] === undefined ? null : toQuestion(rows[0]);
  }

  /** A new draft; `null` when the key is taken. */
  async insertQuestion(
    manager: EntityManager,
    key: string,
    fields: BeeQuestionFields,
    actorId: string | null,
  ): Promise<BeeQuestionRow | null> {
    const rows: QuestionRecord[] = await manager.query(
      `INSERT INTO bee_questions (key, kind, prompt_json, options_json, required, position,
         created_by, updated_by)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $7)
       ON CONFLICT (key) DO NOTHING
       RETURNING ${QUESTION_COLUMNS}`,
      [
        key,
        fields.kind,
        JSON.stringify(fields.prompt),
        JSON.stringify(fields.options),
        fields.required,
        fields.position,
        actorId,
      ],
    );
    return rows[0] === undefined ? null : toQuestion(rows[0]);
  }

  async updateQuestion(
    manager: EntityManager,
    key: string,
    fields: BeeQuestionFields,
    actorId: string | null,
  ): Promise<BeeQuestionRow> {
    const rows: QuestionRecord[] = await manager.query(
      `WITH updated AS (
         UPDATE bee_questions
            SET kind = $2, prompt_json = $3::jsonb, options_json = $4::jsonb, required = $5,
                position = $6, updated_by = $7, updated_at = now()
          WHERE key = $1
         RETURNING ${QUESTION_COLUMNS}
       ) SELECT * FROM updated`,
      [
        key,
        fields.kind,
        JSON.stringify(fields.prompt),
        JSON.stringify(fields.options),
        fields.required,
        fields.position,
        actorId,
      ],
    );
    return toQuestion(rows[0]!);
  }

  /** Move a question to `state`, stamping the time the state is named for. */
  async setQuestionState(
    manager: EntityManager,
    key: string,
    state: BeeQuestionState,
    actorId: string | null,
    now: Date,
  ): Promise<BeeQuestionRow> {
    const rows: QuestionRecord[] = await manager.query(
      `WITH updated AS (
         UPDATE bee_questions
            SET state = $2,
                published_at = CASE WHEN $2 = 'live' THEN $4::timestamptz ELSE published_at END,
                retired_at = CASE WHEN $2 = 'retired' THEN $4::timestamptz ELSE retired_at END,
                updated_by = $3, updated_at = now()
          WHERE key = $1
         RETURNING ${QUESTION_COLUMNS}
       ) SELECT * FROM updated`,
      [key, state, actorId, now],
    );
    return toQuestion(rows[0]!);
  }

  /** Delete a draft. `false` when there is no draft under that key. */
  async deleteDraft(manager: EntityManager, key: string): Promise<boolean> {
    const rows: { key: string }[] = await manager.query(
      `WITH deleted AS (
         DELETE FROM bee_questions WHERE key = $1 AND state = 'draft' RETURNING key
       ) SELECT * FROM deleted`,
      [key],
    );
    return rows.length > 0;
  }

  async questionCounts(): Promise<Record<BeeQuestionState, number>> {
    const rows: { state: BeeQuestionState; count: string }[] = await this.dataSource.query(
      `SELECT state, count(*)::text AS count FROM bee_questions GROUP BY state`,
    );
    const counts: Record<BeeQuestionState, number> = { draft: 0, live: 0, retired: 0 };
    for (const row of rows) counts[row.state] = Number(row.count);
    return counts;
  }

  /* --------------------------------------------------------------- answers */

  async answersOf(userIds: readonly string[]): Promise<Map<string, BeeAnswerRow[]>> {
    const byUser = new Map<string, BeeAnswerRow[]>();
    if (userIds.length === 0) return byUser;
    const rows: {
      user_id: string;
      question_key: string;
      value_json: BeeAnswerValue;
      answered_at: Date;
    }[] = await this.dataSource.query(
      `SELECT user_id, question_key, value_json, answered_at FROM bee_answers
        WHERE user_id = ANY($1::uuid[]) ORDER BY question_key`,
      [userIds],
    );
    for (const row of rows) {
      const answers = byUser.get(row.user_id) ?? [];
      answers.push({
        questionKey: row.question_key,
        value: row.value_json,
        answeredAt: row.answered_at,
      });
      byUser.set(row.user_id, answers);
    }
    return byUser;
  }

  async upsertAnswers(
    manager: EntityManager,
    userId: string,
    answers: readonly { readonly questionKey: string; readonly value: BeeAnswerValue }[],
    now: Date,
  ): Promise<void> {
    for (const answer of answers) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction's connection runs them in order anyway
      await manager.query(
        `INSERT INTO bee_answers (user_id, question_key, value_json, answered_at)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (user_id, question_key)
         DO UPDATE SET value_json = EXCLUDED.value_json, answered_at = EXCLUDED.answered_at`,
        [userId, answer.questionKey, JSON.stringify(answer.value), now],
      );
    }
  }

  /** People who answered at least one live question. */
  async answeredCount(): Promise<number> {
    const rows: { count: string }[] = await this.dataSource.query(
      `SELECT count(DISTINCT a.user_id)::text AS count
         FROM bee_answers a JOIN bee_questions q ON q.key = a.question_key
        WHERE q.state = 'live'`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  /* ------------------------------------------------------------- proposals */

  /** Claim one person's draw for one day; `false` when somebody already has. */
  async claimRun(userId: string, day: string, now: Date): Promise<boolean> {
    const rows: { user_id: string }[] = await this.dataSource.query(
      `INSERT INTO bee_proposal_runs (user_id, day, drawn_at) VALUES ($1, $2::date, $3)
       ON CONFLICT (user_id, day) DO NOTHING RETURNING user_id`,
      [userId, day, now],
    );
    return rows.length > 0;
  }

  /** Give a claimed draw back, so the next read draws again (a draw that failed). */
  async releaseRun(userId: string, day: string): Promise<void> {
    await this.dataSource.query(
      `DELETE FROM bee_proposal_runs WHERE user_id = $1 AND day = $2::date`,
      [userId, day],
    );
  }

  /** The latest day a draw was claimed for this person, or `null`. */
  async latestRunDay(userId: string): Promise<string | null> {
    const rows: { day: string }[] = await this.dataSource.query(
      `SELECT to_char(max(day), 'YYYY-MM-DD') AS day FROM bee_proposal_runs WHERE user_id = $1`,
      [userId],
    );
    return rows[0]?.day ?? null;
  }

  /** Everybody this person already has a proposal with, in any state. */
  async counterpartsOf(userId: string): Promise<Set<string>> {
    const rows: { other: string }[] = await this.dataSource.query(
      `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS other
         FROM bee_proposals WHERE user_a = $1 OR user_b = $1`,
      [userId],
    );
    return new Set(rows.map((row) => row.other));
  }

  /**
   * Among `userIds`, the people already in `limit` or more proposals made on
   * `day` — Bee's bound on how many proposals one person receives in a day.
   */
  async busyAmong(userIds: readonly string[], day: string, limit: number): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows: { user_id: string }[] = await this.dataSource.query(
      `SELECT u.user_id
         FROM unnest($1::uuid[]) AS u(user_id)
         JOIN bee_proposals p ON p.day = $2::date AND u.user_id IN (p.user_a, p.user_b)
        GROUP BY u.user_id
       HAVING count(*) >= $3`,
      [userIds, day, limit],
    );
    return new Set(rows.map((row) => row.user_id));
  }

  /** Insert proposals; a pair that already has one is skipped. Returns what was written. */
  async insertProposals(proposals: readonly NewBeeProposal[]): Promise<BeeProposalRow[]> {
    const written: BeeProposalRow[] = [];
    for (const proposal of proposals) {
      // oxlint-disable-next-line no-await-in-loop -- a handful per day, written in the model's order
      const rows: ProposalRecord[] = await this.dataSource.query(
        `INSERT INTO bee_proposals (user_a, user_b, proposed_for, day, ranked_by, reason, expires_at)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7)
         ON CONFLICT (user_a, user_b) DO NOTHING
         RETURNING ${PROPOSAL_COLUMNS}`,
        [
          proposal.userA,
          proposal.userB,
          proposal.proposedFor,
          proposal.day,
          proposal.rankedBy,
          proposal.reason,
          proposal.expiresAt,
        ],
      );
      if (rows[0] !== undefined) written.push(toProposal(rows[0]));
    }
    return written;
  }

  /**
   * One person's proposals worth showing: open and unexpired, or settled
   * within the last day — newest first, bounded.
   */
  async proposalsOf(userId: string, now: Date, limit: number): Promise<BeeProposalRow[]> {
    const rows: ProposalRecord[] = await this.dataSource.query(
      `SELECT ${PROPOSAL_COLUMNS} FROM bee_proposals
        WHERE (user_a = $1 OR user_b = $1)
          AND ((status = 'open' AND expires_at > $2) OR updated_at > $2::timestamptz - interval '1 day')
        ORDER BY created_at DESC, id
        LIMIT $3`,
      [userId, now, limit],
    );
    return rows.map(toProposal);
  }

  async proposal(id: string, manager?: EntityManager): Promise<BeeProposalRow | null> {
    const rows: ProposalRecord[] = await this.runner(manager).query(
      `SELECT ${PROPOSAL_COLUMNS} FROM bee_proposals WHERE id = $1
       ${manager === undefined ? '' : 'FOR UPDATE'}`,
      [id],
    );
    return rows[0] === undefined ? null : toProposal(rows[0]);
  }

  /** Record one side's answer, the status it leads to and (for a match) the match. */
  async answerProposal(
    manager: EntityManager,
    id: string,
    side: 'a' | 'b',
    decision: BeeDecision,
    status: BeeStoredProposalStatus,
    matchId: string | null,
  ): Promise<BeeProposalRow> {
    const column = side === 'a' ? 'decision_a' : 'decision_b';
    const rows: ProposalRecord[] = await manager.query(
      `WITH updated AS (
         UPDATE bee_proposals
            SET ${column} = $2, status = $3, match_id = $4, updated_at = now()
          WHERE id = $1
         RETURNING ${PROPOSAL_COLUMNS}
       ) SELECT * FROM updated`,
      [id, decision, status, matchId],
    );
    return toProposal(rows[0]!);
  }

  async proposalCounts(now: Date): Promise<BeeProposalCounts> {
    const rows: {
      open: string;
      matched: string;
      declined: string;
      expired: string;
      by_model: string;
      by_answers: string;
    }[] = await this.dataSource.query(
      `SELECT count(*) FILTER (WHERE status = 'open' AND expires_at > $1)::text AS open,
              count(*) FILTER (WHERE status = 'matched')::text AS matched,
              count(*) FILTER (WHERE status = 'declined')::text AS declined,
              count(*) FILTER (WHERE status = 'open' AND expires_at <= $1)::text AS expired,
              count(*) FILTER (WHERE ranked_by = 'model')::text AS by_model,
              count(*) FILTER (WHERE ranked_by = 'answers')::text AS by_answers
         FROM bee_proposals`,
      [now],
    );
    const row = rows[0];
    return {
      open: Number(row?.open ?? 0),
      matched: Number(row?.matched ?? 0),
      declined: Number(row?.declined ?? 0),
      expired: Number(row?.expired ?? 0),
      byModel: Number(row?.by_model ?? 0),
      byAnswers: Number(row?.by_answers ?? 0),
    };
  }

  /* ----------------------------------------------------------- data rights */

  /** `AUTH-6`: every row naming this account, from either side of a proposal. */
  async eraseUser(userId: string): Promise<Record<string, number>> {
    return this.dataSource.transaction(async (manager) => {
      const count = async (sql: string): Promise<number> => {
        const rows: { n: string }[] = await manager.query(
          `WITH deleted AS (${sql} RETURNING 1) SELECT count(*)::text AS n FROM deleted`,
          [userId],
        );
        return Number(rows[0]?.n ?? 0);
      };
      return {
        bee_answers: await count(`DELETE FROM bee_answers WHERE user_id = $1`),
        bee_proposals: await count(`DELETE FROM bee_proposals WHERE user_a = $1 OR user_b = $1`),
        bee_proposal_runs: await count(`DELETE FROM bee_proposal_runs WHERE user_id = $1`),
      };
    });
  }

  /** Every proposal naming this account, for the export. */
  async allProposalsOf(userId: string): Promise<BeeProposalRow[]> {
    const rows: ProposalRecord[] = await this.dataSource.query(
      `SELECT ${PROPOSAL_COLUMNS} FROM bee_proposals WHERE user_a = $1 OR user_b = $1
        ORDER BY created_at`,
      [userId],
    );
    return rows.map(toProposal);
  }
}
