/**
 * The AI receptionist's four tables (P99a · `AIP-1`;
 * `1789009200000-CreateReceptionist`). Parameterised SQL only; nothing here
 * decides anything — the services do, and a unit test supplies a fake of this
 * class.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  CallAction,
  ReceptionistCallState,
  ReceptionistCallStatus,
  ReceptionistFaqEntry,
  ReceptionistGreeting,
  ReceptionistLeadAnswer,
  ReceptionistMode,
  ReceptionistOutcome,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

export interface ReceptionistSettingsRow {
  readonly businessId: string;
  readonly enabled: boolean;
  readonly mode: ReceptionistMode;
  readonly agentName: string;
  readonly voice: string;
  readonly locale: string;
  readonly languages: readonly string[];
  readonly greetings: readonly ReceptionistGreeting[];
  readonly faq: readonly ReceptionistFaqEntry[];
  readonly leadQuestions: readonly string[];
  readonly transferPhoneEncrypted: Buffer | null;
  readonly recording: boolean;
  readonly appointmentUrl: string | null;
  readonly updatedBy: string | null;
  readonly updatedAt: Date;
}

export type ReceptionistSettingsWriteRow = Omit<ReceptionistSettingsRow, 'updatedAt'>;

export interface ReceptionistNumberRow {
  readonly id: string;
  readonly businessId: string;
  readonly number: string;
  readonly provider: string;
  readonly providerRef: string;
  readonly createdAt: Date;
  readonly releasedAt: Date | null;
}

export interface ReceptionistCallRow {
  readonly id: string;
  readonly businessId: string;
  readonly numberId: string;
  readonly provider: string;
  readonly providerCallId: string;
  readonly callerPhoneEncrypted: Buffer | null;
  readonly callerIndex: string | null;
  readonly status: ReceptionistCallStatus;
  readonly outcome: ReceptionistOutcome | null;
  readonly language: string;
  readonly state: ReceptionistCallState | null;
  readonly lastActions: readonly CallAction[];
  readonly version: number;
  readonly callerName: string | null;
  readonly message: string | null;
  readonly lead: readonly ReceptionistLeadAnswer[];
  readonly links: readonly string[];
  readonly skills: readonly string[];
  readonly transferred: boolean;
  readonly recordingRef: string | null;
  readonly recordingDeletedAt: Date | null;
  readonly transcript: string | null;
  readonly summary: string | null;
  readonly summarisedAt: Date | null;
  readonly redactedAt: Date | null;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
  readonly durationSeconds: number | null;
}

export interface NewCall {
  readonly businessId: string;
  readonly numberId: string;
  readonly provider: string;
  readonly providerCallId: string;
  readonly callerPhoneEncrypted: Buffer | null;
  readonly callerIndex: string | null;
  readonly status: ReceptionistCallStatus;
  readonly outcome: ReceptionistOutcome | null;
  readonly language: string;
  readonly state: ReceptionistCallState | null;
  readonly lastActions: readonly CallAction[];
  readonly startedAt: Date;
}

/** What one turn writes; `null` fields are left as they are. */
export interface CallProgress {
  readonly state: ReceptionistCallState;
  readonly language: string;
  readonly lastActions: readonly CallAction[];
  readonly outcome: ReceptionistOutcome | null;
  readonly callerName: string | null;
  readonly message: string | null;
  readonly lead: readonly ReceptionistLeadAnswer[];
  readonly links: readonly string[];
  readonly skills: readonly string[];
  readonly transferred: boolean;
}

export interface CallListFilter {
  readonly outcome?: ReceptionistOutcome | undefined;
  readonly before?: Date | undefined;
  readonly limit: number;
}

interface SettingsRecord {
  business_id: string;
  enabled: boolean;
  mode: ReceptionistMode;
  agent_name: string;
  voice: string;
  locale: string;
  languages: string[] | null;
  greetings: ReceptionistGreeting[];
  faq: ReceptionistFaqEntry[];
  lead_questions: string[];
  transfer_phone_encrypted: Buffer | null;
  recording: boolean;
  appointment_url: string | null;
  updated_by: string | null;
  updated_at: Date | string;
}

interface NumberRecord {
  id: string;
  business_id: string;
  number: string;
  provider: string;
  provider_ref: string;
  created_at: Date | string;
  released_at: Date | string | null;
}

interface CallRecord {
  id: string;
  business_id: string;
  number_id: string;
  provider: string;
  provider_call_id: string;
  caller_phone_encrypted: Buffer | null;
  caller_index: string | null;
  status: ReceptionistCallStatus;
  outcome: ReceptionistOutcome | null;
  language: string;
  state: ReceptionistCallState | null;
  last_actions: CallAction[] | null;
  version: number;
  caller_name: string | null;
  message: string | null;
  lead: ReceptionistLeadAnswer[] | null;
  links: string[] | null;
  skills: string[] | null;
  transferred: boolean;
  recording_ref: string | null;
  recording_deleted_at: Date | string | null;
  transcript: string | null;
  summary: string | null;
  summarised_at: Date | string | null;
  redacted_at: Date | string | null;
  started_at: Date | string;
  ended_at: Date | string | null;
  duration_seconds: number | null;
}

const SETTINGS_COLUMNS = `business_id, enabled, mode, agent_name, voice, locale, languages, greetings,
  faq, lead_questions, transfer_phone_encrypted, recording, appointment_url, updated_by, updated_at`;
const NUMBER_COLUMNS = 'id, business_id, number, provider, provider_ref, created_at, released_at';
const CALL_COLUMNS = `id, business_id, number_id, provider, provider_call_id, caller_phone_encrypted,
  caller_index, status, outcome, language, state, last_actions, version, caller_name, message, lead,
  links, skills, transferred, recording_ref, recording_deleted_at, transcript, summary, summarised_at,
  redacted_at, started_at, ended_at, duration_seconds`;

const date = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));
const maybeDate = (value: Date | string | null): Date | null =>
  value === null ? null : date(value);

const settingsOf = (row: SettingsRecord): ReceptionistSettingsRow => ({
  businessId: row.business_id,
  enabled: row.enabled,
  mode: row.mode,
  agentName: row.agent_name,
  voice: row.voice,
  locale: row.locale,
  languages: row.languages ?? [],
  greetings: row.greetings,
  faq: row.faq,
  leadQuestions: row.lead_questions,
  transferPhoneEncrypted: row.transfer_phone_encrypted,
  recording: row.recording,
  appointmentUrl: row.appointment_url,
  updatedBy: row.updated_by,
  updatedAt: date(row.updated_at),
});

const numberOf = (row: NumberRecord): ReceptionistNumberRow => ({
  id: row.id,
  businessId: row.business_id,
  number: row.number,
  provider: row.provider,
  providerRef: row.provider_ref,
  createdAt: date(row.created_at),
  releasedAt: maybeDate(row.released_at),
});

const callOf = (row: CallRecord): ReceptionistCallRow => ({
  id: row.id,
  businessId: row.business_id,
  numberId: row.number_id,
  provider: row.provider,
  providerCallId: row.provider_call_id,
  callerPhoneEncrypted: row.caller_phone_encrypted,
  callerIndex: row.caller_index,
  status: row.status,
  outcome: row.outcome,
  language: row.language,
  state: row.state,
  lastActions: row.last_actions ?? [],
  version: row.version,
  callerName: row.caller_name,
  message: row.message,
  lead: row.lead ?? [],
  links: row.links ?? [],
  skills: row.skills ?? [],
  transferred: row.transferred,
  recordingRef: row.recording_ref,
  recordingDeletedAt: maybeDate(row.recording_deleted_at),
  transcript: row.transcript,
  summary: row.summary,
  summarisedAt: maybeDate(row.summarised_at),
  redactedAt: maybeDate(row.redacted_at),
  startedAt: date(row.started_at),
  endedAt: maybeDate(row.ended_at),
  durationSeconds: row.duration_seconds,
});

const json = (value: unknown): string => JSON.stringify(value);

@Injectable()
export class ReceptionistStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): DataSource | EntityManager {
    return manager ?? this.dataSource;
  }

  /* ------------------------------------------------------------ settings */

  async settings(businessId: string): Promise<ReceptionistSettingsRow | null> {
    const rows = await this.dataSource.query<SettingsRecord[]>(
      `SELECT ${SETTINGS_COLUMNS} FROM receptionist_settings WHERE business_id = $1`,
      [businessId],
    );
    return rows[0] === undefined ? null : settingsOf(rows[0]);
  }

  async saveSettings(row: ReceptionistSettingsWriteRow): Promise<ReceptionistSettingsRow> {
    const rows = await this.dataSource.query<SettingsRecord[]>(
      `INSERT INTO receptionist_settings (business_id, enabled, mode, agent_name, voice, locale,
         languages, greetings, faq, lead_questions, transfer_phone_encrypted, recording,
         appointment_url, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11, $12, $13, $14)
       ON CONFLICT (business_id) DO UPDATE SET
         enabled = EXCLUDED.enabled, mode = EXCLUDED.mode, agent_name = EXCLUDED.agent_name,
         voice = EXCLUDED.voice, locale = EXCLUDED.locale, languages = EXCLUDED.languages,
         greetings = EXCLUDED.greetings, faq = EXCLUDED.faq,
         lead_questions = EXCLUDED.lead_questions,
         transfer_phone_encrypted = EXCLUDED.transfer_phone_encrypted,
         recording = EXCLUDED.recording, appointment_url = EXCLUDED.appointment_url,
         updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING ${SETTINGS_COLUMNS}`,
      [
        row.businessId,
        row.enabled,
        row.mode,
        row.agentName,
        row.voice,
        row.locale,
        [...row.languages],
        json(row.greetings),
        json(row.faq),
        json(row.leadQuestions),
        row.transferPhoneEncrypted,
        row.recording,
        row.appointmentUrl,
        row.updatedBy,
      ],
    );
    return settingsOf(rows[0] as SettingsRecord);
  }

  /* ------------------------------------------------------------- numbers */

  async liveNumberOf(businessId: string): Promise<ReceptionistNumberRow | null> {
    const rows = await this.dataSource.query<NumberRecord[]>(
      `SELECT ${NUMBER_COLUMNS} FROM receptionist_numbers
        WHERE business_id = $1 AND released_at IS NULL`,
      [businessId],
    );
    return rows[0] === undefined ? null : numberOf(rows[0]);
  }

  async liveNumberByE164(number: string): Promise<ReceptionistNumberRow | null> {
    const rows = await this.dataSource.query<NumberRecord[]>(
      `SELECT ${NUMBER_COLUMNS} FROM receptionist_numbers
        WHERE number = $1 AND released_at IS NULL`,
      [number],
    );
    return rows[0] === undefined ? null : numberOf(rows[0]);
  }

  /**
   * Platform counts for the admin console (P99d): live numbers per provider
   * and businesses switched on. Counts only — no business is named.
   */
  async platformCounts(): Promise<{
    readonly liveNumbers: ReadonlyMap<string, number>;
    readonly switchedOn: number;
  }> {
    const [numbers, settings] = await Promise.all([
      this.dataSource.query<{ provider: string; numbers: string }[]>(
        `SELECT provider, count(*) AS numbers FROM receptionist_numbers
          WHERE released_at IS NULL GROUP BY provider`,
      ),
      this.dataSource.query<{ enabled: string }[]>(
        'SELECT count(*) AS enabled FROM receptionist_settings WHERE enabled',
      ),
    ]);
    return {
      liveNumbers: new Map(numbers.map((row) => [row.provider, Number(row.numbers)])),
      switchedOn: Number(settings[0]?.enabled ?? 0),
    };
  }

  /** `null` when the business already holds a live number (the unique index refused it). */
  async insertNumber(input: {
    readonly businessId: string;
    readonly number: string;
    readonly provider: string;
    readonly providerRef: string;
    readonly createdBy: string;
  }): Promise<ReceptionistNumberRow | null> {
    const rows = await this.dataSource.query<NumberRecord[]>(
      `INSERT INTO receptionist_numbers (business_id, number, provider, provider_ref, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING
       RETURNING ${NUMBER_COLUMNS}`,
      [input.businessId, input.number, input.provider, input.providerRef, input.createdBy],
    );
    return rows[0] === undefined ? null : numberOf(rows[0]);
  }

  async releaseNumber(id: string, now: Date): Promise<void> {
    await this.dataSource.query(
      `UPDATE receptionist_numbers SET released_at = $2 WHERE id = $1 AND released_at IS NULL`,
      [id, now],
    );
  }

  /** Serialise number changes for one business (buying twice costs twice). */
  async lockBusiness(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext('receptionist:' || $1))`, [
      businessId,
    ]);
  }

  /* --------------------------------------------------------------- calls */

  /** The call, created — or the one a redelivered webhook already created. */
  async openCall(
    call: NewCall,
  ): Promise<{ readonly row: ReceptionistCallRow; readonly created: boolean }> {
    const inserted = await this.dataSource.query<CallRecord[]>(
      `INSERT INTO receptionist_calls (business_id, number_id, provider, provider_call_id,
         caller_phone_encrypted, caller_index, status, outcome, language, state, last_actions,
         started_at, ended_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12,
         CASE WHEN $7 = 'completed' THEN $12::timestamptz END)
       ON CONFLICT (provider, provider_call_id) DO NOTHING
       RETURNING ${CALL_COLUMNS}`,
      [
        call.businessId,
        call.numberId,
        call.provider,
        call.providerCallId,
        call.callerPhoneEncrypted,
        call.callerIndex,
        call.status,
        call.outcome,
        call.language,
        call.state === null ? null : json(call.state),
        json(call.lastActions),
        call.startedAt,
      ],
    );
    if (inserted[0] !== undefined) return { row: callOf(inserted[0]), created: true };
    const existing = await this.callByProviderRef(call.provider, call.providerCallId);
    if (existing === null) throw new Error('A call conflicted and then could not be read.');
    return { row: existing, created: false };
  }

  async callById(id: string): Promise<ReceptionistCallRow | null> {
    const rows = await this.dataSource.query<CallRecord[]>(
      `SELECT ${CALL_COLUMNS} FROM receptionist_calls WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : callOf(rows[0]);
  }

  async callByProviderRef(provider: string, ref: string): Promise<ReceptionistCallRow | null> {
    const rows = await this.dataSource.query<CallRecord[]>(
      `SELECT ${CALL_COLUMNS} FROM receptionist_calls WHERE provider = $1 AND provider_call_id = $2`,
      [provider, ref],
    );
    return rows[0] === undefined ? null : callOf(rows[0]);
  }

  /** One turn, if nobody else wrote since `version` was read. */
  async advanceCall(id: string, version: number, progress: CallProgress): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH changed AS (
         UPDATE receptionist_calls SET
         state = $3::jsonb, language = $4, last_actions = $5::jsonb, outcome = $6,
         caller_name = $7, message = $8, lead = $9::jsonb, links = $10, skills = $11,
         transferred = $12, version = version + 1
       WHERE id = $1 AND version = $2 AND redacted_at IS NULL
       RETURNING id)
       SELECT * FROM changed`,
      [
        id,
        version,
        json(progress.state),
        progress.language,
        json(progress.lastActions),
        progress.outcome,
        progress.callerName,
        progress.message,
        json(progress.lead),
        [...progress.links],
        [...progress.skills],
        progress.transferred,
      ],
    );
    return rows.length > 0;
  }

  /** The provider says the call is over. Once: the first report wins. */
  async endCall(
    provider: string,
    ref: string,
    ended: { readonly at: Date; readonly durationSeconds: number | null },
  ): Promise<ReceptionistCallRow | null> {
    const rows = await this.dataSource.query<CallRecord[]>(
      `WITH changed AS (
         UPDATE receptionist_calls SET status = 'completed', ended_at = $3,
         duration_seconds = COALESCE($4, duration_seconds),
         outcome = COALESCE(outcome, 'abandoned')
       WHERE provider = $1 AND provider_call_id = $2 AND status = 'in_progress'
       RETURNING ${CALL_COLUMNS})
       SELECT * FROM changed`,
      [provider, ref, ended.at, ended.durationSeconds],
    );
    return rows[0] === undefined ? null : callOf(rows[0]);
  }

  /** Record the recording's id once; `null` when the call is unknown or already has one. */
  async setRecording(
    provider: string,
    ref: string,
    recordingRef: string,
  ): Promise<ReceptionistCallRow | null> {
    const rows = await this.dataSource.query<CallRecord[]>(
      `WITH changed AS (
         UPDATE receptionist_calls SET recording_ref = $3
        WHERE provider = $1 AND provider_call_id = $2 AND recording_ref IS NULL
          AND redacted_at IS NULL
        RETURNING ${CALL_COLUMNS})
       SELECT * FROM changed`,
      [provider, ref, recordingRef],
    );
    return rows[0] === undefined ? null : callOf(rows[0]);
  }

  /** The words a transcription and summary produced; never over a redacted row. */
  async setSummary(
    id: string,
    transcript: string | null,
    summary: string | null,
    now: Date,
  ): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH changed AS (
         UPDATE receptionist_calls SET transcript = $2, summary = $3, summarised_at = $4
        WHERE id = $1 AND redacted_at IS NULL AND summarised_at IS NULL
        RETURNING id)
       SELECT * FROM changed`,
      [id, transcript, summary, now],
    );
    return rows.length > 0;
  }

  async callsFromSince(businessId: string, callerIndex: string, since: Date): Promise<number> {
    const rows = await this.dataSource.query<{ count: string }[]>(
      `SELECT count(*) AS count FROM receptionist_calls
        WHERE business_id = $1 AND caller_index = $2 AND started_at >= $3`,
      [businessId, callerIndex, since],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async listCalls(businessId: string, filter: CallListFilter): Promise<ReceptionistCallRow[]> {
    const rows = await this.dataSource.query<CallRecord[]>(
      `SELECT ${CALL_COLUMNS} FROM receptionist_calls
        WHERE business_id = $1
          AND ($2::text IS NULL OR outcome = $2)
          AND ($3::timestamptz IS NULL OR started_at < $3)
        ORDER BY started_at DESC, id DESC
        LIMIT $4`,
      [businessId, filter.outcome ?? null, filter.before ?? null, filter.limit],
    );
    return rows.map(callOf);
  }

  async outcomeCounts(
    businessId: string,
    since: Date,
  ): Promise<
    {
      readonly outcome: ReceptionistOutcome | null;
      readonly calls: number;
      readonly seconds: number;
    }[]
  > {
    const rows = await this.dataSource.query<
      { outcome: ReceptionistOutcome | null; calls: string; seconds: string | null }[]
    >(
      `SELECT outcome, count(*) AS calls, COALESCE(SUM(duration_seconds), 0) AS seconds
         FROM receptionist_calls
        WHERE business_id = $1 AND started_at >= $2
        GROUP BY outcome`,
      [businessId, since],
    );
    return rows.map((row) => ({
      outcome: row.outcome,
      calls: Number(row.calls),
      seconds: Number(row.seconds ?? 0),
    }));
  }

  /* ------------------------------------------------------------- blocks */

  async isBlocked(businessId: string, callerIndex: string): Promise<boolean> {
    const rows = await this.dataSource.query<unknown[]>(
      `SELECT 1 FROM receptionist_blocked_callers WHERE business_id = $1 AND caller_index = $2`,
      [businessId, callerIndex],
    );
    return rows.length > 0;
  }

  async blockedAmong(businessId: string, indexes: readonly string[]): Promise<Set<string>> {
    if (indexes.length === 0) return new Set();
    const rows = await this.dataSource.query<{ caller_index: string }[]>(
      `SELECT caller_index FROM receptionist_blocked_callers
        WHERE business_id = $1 AND caller_index = ANY($2::text[])`,
      [businessId, [...indexes]],
    );
    return new Set(rows.map((row) => row.caller_index));
  }

  async block(businessId: string, callerIndex: string, blockedBy: string): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO receptionist_blocked_callers (business_id, caller_index, blocked_by)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [businessId, callerIndex, blockedBy],
    );
  }

  async unblock(businessId: string, callerIndex: string): Promise<void> {
    await this.dataSource.query(
      `DELETE FROM receptionist_blocked_callers WHERE business_id = $1 AND caller_index = $2`,
      [businessId, callerIndex],
    );
  }

  /* ----------------------------------------------------------- retention */

  /** Recordings started before `before` and not yet deleted, oldest first. */
  async recordingsDue(
    before: Date,
    limit: number,
  ): Promise<{ readonly id: string; readonly provider: string; readonly recordingRef: string }[]> {
    const rows = await this.dataSource.query<
      { id: string; provider: string; recording_ref: string }[]
    >(
      `SELECT id, provider, recording_ref FROM receptionist_calls
        WHERE recording_ref IS NOT NULL AND recording_deleted_at IS NULL AND started_at < $1
        ORDER BY started_at
        LIMIT $2`,
      [before, limit],
    );
    return rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      recordingRef: row.recording_ref,
    }));
  }

  async markRecordingDeleted(id: string, now: Date): Promise<void> {
    await this.dataSource.query(
      `UPDATE receptionist_calls SET recording_deleted_at = $2
        WHERE id = $1 AND recording_deleted_at IS NULL`,
      [id, now],
    );
  }

  /**
   * Erase the words of calls started before `before` — and never a call still
   * in progress — keeping the row as a count. Returns how many were erased.
   */
  async redactBefore(before: Date, now: Date, limit: number): Promise<number> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH changed AS (
         UPDATE receptionist_calls SET
         redacted_at = $2, state = NULL, last_actions = '[]'::jsonb, caller_name = NULL,
         message = NULL, lead = '[]'::jsonb, transcript = NULL, summary = NULL,
         caller_phone_encrypted = NULL, caller_index = NULL
       WHERE id IN (
         SELECT id FROM receptionist_calls
          WHERE redacted_at IS NULL AND started_at < $1 AND status = 'completed'
          ORDER BY started_at
          LIMIT $3
          FOR UPDATE SKIP LOCKED)
       RETURNING id)
       SELECT * FROM changed`,
      [before, now, limit],
    );
    return rows.length;
  }

  /* --------------------------------------------------------- data rights */

  /** Forget which team member saved settings, bought a number or blocked a caller. */
  async forgetStaff(userId: string, manager?: EntityManager): Promise<number> {
    // One statement at a time: inside a transaction they share one connection.
    const q = this.q(manager);
    const settings = await q.query<unknown[]>(
      `WITH changed AS (
         UPDATE receptionist_settings SET updated_by = NULL WHERE updated_by = $1 RETURNING 1)
       SELECT * FROM changed`,
      [userId],
    );
    const numbers = await q.query<unknown[]>(
      `WITH changed AS (
         UPDATE receptionist_numbers SET created_by = NULL WHERE created_by = $1 RETURNING 1)
       SELECT * FROM changed`,
      [userId],
    );
    const blocks = await q.query<unknown[]>(
      `WITH changed AS (
         UPDATE receptionist_blocked_callers SET blocked_by = NULL WHERE blocked_by = $1 RETURNING 1)
       SELECT * FROM changed`,
      [userId],
    );
    return settings.length + numbers.length + blocks.length;
  }

  async staffActsOf(userId: string): Promise<{
    readonly settingsSaved: readonly string[];
    readonly numbersProvisioned: readonly string[];
    readonly callersBlocked: number;
  }> {
    const [settings, numbers, blocks] = await Promise.all([
      this.dataSource.query<{ business_id: string }[]>(
        `SELECT business_id FROM receptionist_settings WHERE updated_by = $1`,
        [userId],
      ),
      this.dataSource.query<{ business_id: string }[]>(
        `SELECT business_id FROM receptionist_numbers WHERE created_by = $1`,
        [userId],
      ),
      this.dataSource.query<{ count: string }[]>(
        `SELECT count(*) AS count FROM receptionist_blocked_callers WHERE blocked_by = $1`,
        [userId],
      ),
    ]);
    return {
      settingsSaved: settings.map((row) => row.business_id),
      numbersProvisioned: numbers.map((row) => row.business_id),
      callersBlocked: Number(blocks[0]?.count ?? 0),
    };
  }
}
