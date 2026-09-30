/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * P99a · `AIP-1` against PostgreSQL: the receptionist's tables as the
 * migration makes them, the store's guards as SQL enforces them, the
 * analytics source's query, and **the retention job** end to end through
 * `ReceptionistRecordsService` over the real store — the unit suite proves the
 * decisions, this proves the statements (the P90a rule: a CHECK or a CTE
 * only a real database evaluates).
 *
 * The schema is every migration in `src/migrations`, imported rather than
 * hand-listed (the P57/P86c drift).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ReceptionistCallState } from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { ReceptionistAnalyticsSource } from '../../src/modules/ai/receptionist/receptionist-analytics.source.js';
import { ReceptionistRecordsService } from '../../src/modules/ai/receptionist/receptionist-records.service.js';
import { ReceptionistStore } from '../../src/modules/ai/receptionist/receptionist.store.js';
import { TelephonyRegistry } from '../../src/modules/ai/receptionist/telephony/telephony.port.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';
import { FakeTelephony } from '../modules/ai/receptionist/support/receptionist-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const BUSINESS = '99999999-3333-4000-8000-000000000001';
const OTHER = '99999999-3333-4000-8000-000000000002';
const STAFF = '99999999-3333-4000-8000-000000000003';
const NOW = new Date('2026-09-29T03:20:00Z');
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

const STATE: ReceptionistCallState = {
  phase: 'conversation',
  language: 'en-US',
  turns: 1,
  silences: 0,
  menuRepeats: 0,
  history: [{ role: 'caller', text: 'Hello' }],
};

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

let dataSource: DataSource;
let store: ReceptionistStore;
let numberId: string;

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }
  store = new ReceptionistStore(dataSource);
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  await dataSource.query(
    'TRUNCATE receptionist_calls, receptionist_numbers, receptionist_settings, receptionist_blocked_callers',
  );
  const number = await store.insertNumber({
    businessId: BUSINESS,
    number: '+14155550000',
    provider: 'fake',
    providerRef: 'ref-line',
    createdBy: STAFF,
  });
  numberId = number?.id ?? '';
});

async function call(
  ref: string,
  options: {
    startedAt?: Date;
    status?: 'in_progress' | 'completed';
    index?: string | null;
    business?: string;
  } = {},
) {
  const { row } = await store.openCall({
    businessId: options.business ?? BUSINESS,
    numberId,
    provider: 'fake',
    providerCallId: ref,
    callerPhoneEncrypted: Buffer.from('sealed'),
    callerIndex: options.index === undefined ? 'idx-caller' : options.index,
    status: options.status ?? 'in_progress',
    outcome: null,
    language: 'en-US',
    state: STATE,
    lastActions: [{ type: 'hangup' }],
    startedAt: options.startedAt ?? NOW,
  });
  return row;
}

describe('receptionist tables (P99a · AIP-1)', () => {
  it('round-trips settings through the upsert, jsonb and the sealed transfer number', async () => {
    const saved = await store.saveSettings({
      businessId: BUSINESS,
      enabled: true,
      mode: 'after_hours',
      agentName: 'Gia',
      voice: 'warm',
      locale: 'en-US',
      languages: ['es-US'],
      greetings: [{ locale: 'en-US', text: 'Hi' }],
      faq: [{ question: 'Parking?', answer: 'Yes' }],
      leadQuestions: ['Party size?'],
      transferPhoneEncrypted: Buffer.from('sealed-transfer'),
      recording: true,
      appointmentUrl: 'https://x.test/book',
      updatedBy: STAFF,
    });
    expect(saved).toMatchObject({
      mode: 'after_hours',
      languages: ['es-US'],
      faq: [{ question: 'Parking?', answer: 'Yes' }],
      leadQuestions: ['Party size?'],
      recording: true,
    });
    expect(saved.transferPhoneEncrypted?.toString()).toBe('sealed-transfer');
    const again = await store.saveSettings({ ...saved, enabled: false, updatedBy: null });
    expect(again.enabled).toBe(false);
    await expect(
      dataSource.query(
        `INSERT INTO receptionist_settings (business_id, mode, agent_name, voice, locale)
         VALUES ($1, 'sometimes', 'a', 'b', 'en')`,
        [OTHER],
      ),
    ).rejects.toThrow(/receptionist_settings_mode_check/u);
  });

  it('holds one live number per business and per number, and frees both on release', async () => {
    expect(
      await store.insertNumber({
        businessId: BUSINESS,
        number: '+14155550001',
        provider: 'fake',
        providerRef: 'r2',
        createdBy: STAFF,
      }),
    ).toBeNull();
    expect(
      await store.insertNumber({
        businessId: OTHER,
        number: '+14155550000',
        provider: 'fake',
        providerRef: 'r3',
        createdBy: STAFF,
      }),
    ).toBeNull();
    await store.releaseNumber(numberId, NOW);
    expect(await store.liveNumberByE164('+14155550000')).toBeNull();
    expect(
      await store.insertNumber({
        businessId: OTHER,
        number: '+14155550000',
        provider: 'fake',
        providerRef: 'r4',
        createdBy: STAFF,
      }),
    ).not.toBeNull();
  });

  it('counts live numbers per provider and businesses switched on, for the admin console (P99d)', async () => {
    const settings = (businessId: string, enabled: boolean) => ({
      businessId,
      enabled,
      mode: 'always' as const,
      agentName: 'Gia',
      voice: 'warm',
      locale: 'en-US',
      languages: [],
      greetings: [],
      faq: [],
      leadQuestions: [],
      transferPhoneEncrypted: null,
      recording: false,
      appointmentUrl: null,
      updatedBy: STAFF,
    });
    await store.saveSettings(settings(BUSINESS, true));
    await store.saveSettings(settings(OTHER, false));
    const other = await store.insertNumber({
      businessId: OTHER,
      number: '+14155550009',
      provider: 'other',
      providerRef: 'r9',
      createdBy: STAFF,
    });
    expect(await store.platformCounts()).toEqual({
      liveNumbers: new Map([
        ['fake', 1],
        ['other', 1],
      ]),
      switchedOn: 1,
    });

    // A released number no longer answers, so it is no longer counted.
    await store.releaseNumber(other?.id ?? '', NOW);
    expect((await store.platformCounts()).liveNumbers).toEqual(new Map([['fake', 1]]));
  });

  it('opens a call once per provider call id', async () => {
    const first = await call('CA1');
    const again = await store.openCall({
      businessId: BUSINESS,
      numberId,
      provider: 'fake',
      providerCallId: 'CA1',
      callerPhoneEncrypted: null,
      callerIndex: null,
      status: 'completed',
      outcome: 'spam',
      language: 'es-US',
      state: null,
      lastActions: [],
      startedAt: NOW,
    });
    expect(again).toMatchObject({ created: false });
    expect(again.row.id).toBe(first.id);
    expect(again.row.lastActions).toEqual([{ type: 'hangup' }]);
    expect(first.state).toEqual(STATE);
  });

  it('writes a turn only over the version it read', async () => {
    const row = await call('CA2');
    const progress = {
      state: { ...STATE, turns: 2 },
      language: 'en-US',
      lastActions: [{ type: 'reject' as const }],
      outcome: 'lead' as const,
      callerName: 'Sam',
      message: null,
      lead: [{ question: 'Q', answer: 'A' }],
      links: ['appointment'],
      skills: [],
      transferred: false,
    };
    expect(await store.advanceCall(row.id, 0, progress)).toBe(true);
    expect(await store.advanceCall(row.id, 0, progress)).toBe(false);
    const read = await store.callById(row.id);
    expect(read).toMatchObject({
      version: 1,
      outcome: 'lead',
      links: ['appointment'],
      callerName: 'Sam',
    });
    await expect(
      dataSource.query(`UPDATE receptionist_calls SET outcome = 'maybe' WHERE id = $1`, [row.id]),
    ).rejects.toThrow(/receptionist_calls_outcome_check/u);
  });

  it('ends a call once, keeping an outcome it has and calling one without it abandoned', async () => {
    await call('CA3');
    const ended = await store.endCall('fake', 'CA3', { at: NOW, durationSeconds: 61 });
    expect(ended).toMatchObject({ status: 'completed', outcome: 'abandoned', durationSeconds: 61 });
    expect(await store.endCall('fake', 'CA3', { at: NOW, durationSeconds: 5 })).toBeNull();
  });

  it('records a recording and a summary once, never over erased words', async () => {
    const row = await call('CA4', { status: 'completed' });
    expect(await store.setRecording('fake', 'CA4', 'RE-1')).not.toBeNull();
    expect(await store.setRecording('fake', 'CA4', 'RE-2')).toBeNull();
    expect(await store.setSummary(row.id, 'words', 'gist', NOW)).toBe(true);
    expect(await store.setSummary(row.id, 'other', 'other', NOW)).toBe(false);
    expect(await store.callById(row.id)).toMatchObject({
      recordingRef: 'RE-1',
      transcript: 'words',
      summary: 'gist',
    });
  });

  it('counts a caller’s recent calls and keeps the block list by index', async () => {
    await call('CA5', { startedAt: daysAgo(0) });
    await call('CA6', { startedAt: daysAgo(1) });
    await call('CA7', { startedAt: daysAgo(0), business: OTHER });
    expect(
      await store.callsFromSince(BUSINESS, 'idx-caller', new Date(NOW.getTime() - 3_600_000)),
    ).toBe(1);
    await store.block(BUSINESS, 'idx-caller', STAFF);
    await store.block(BUSINESS, 'idx-caller', STAFF);
    expect(await store.isBlocked(BUSINESS, 'idx-caller')).toBe(true);
    expect(await store.isBlocked(OTHER, 'idx-caller')).toBe(false);
    expect([...(await store.blockedAmong(BUSINESS, ['idx-caller', 'idx-other']))]).toEqual([
      'idx-caller',
    ]);
    await store.unblock(BUSINESS, 'idx-caller');
    expect(await store.isBlocked(BUSINESS, 'idx-caller')).toBe(false);
  });

  it('pages the call log newest first and counts outcomes', async () => {
    const older = await call('CA8', { startedAt: daysAgo(2) });
    const newer = await call('CA9', { startedAt: daysAgo(1) });
    await store.endCall('fake', 'CA8', { at: NOW, durationSeconds: 120 });
    expect((await store.listCalls(BUSINESS, { limit: 10 })).map((r) => r.id)).toEqual([
      newer.id,
      older.id,
    ]);
    expect(
      (await store.listCalls(BUSINESS, { limit: 10, before: daysAgo(1) })).map((r) => r.id),
    ).toEqual([older.id]);
    expect(
      (await store.listCalls(BUSINESS, { limit: 10, outcome: 'abandoned' })).map((r) => r.id),
    ).toEqual([older.id]);
    expect(await store.outcomeCounts(BUSINESS, daysAgo(7))).toEqual(
      expect.arrayContaining([
        { outcome: 'abandoned', calls: 1, seconds: 120 },
        { outcome: null, calls: 1, seconds: 0 },
      ]),
    );
  });

  it('forgets staff attribution and exports what a member did', async () => {
    await store.saveSettings({
      businessId: BUSINESS,
      enabled: false,
      mode: 'always',
      agentName: 'A',
      voice: 'warm',
      locale: 'en-US',
      languages: [],
      greetings: [],
      faq: [],
      leadQuestions: [],
      transferPhoneEncrypted: null,
      recording: false,
      appointmentUrl: null,
      updatedBy: STAFF,
    });
    await store.block(BUSINESS, 'idx-x', STAFF);
    expect(await store.staffActsOf(STAFF)).toEqual({
      settingsSaved: [BUSINESS],
      numbersProvisioned: [BUSINESS],
      callersBlocked: 1,
    });
    expect(await store.transaction(async (manager) => store.forgetStaff(STAFF, manager))).toBe(3);
    expect(await store.staffActsOf(STAFF)).toEqual({
      settingsSaved: [],
      numbersProvisioned: [],
      callersBlocked: 0,
    });
  });

  it('the analytics source counts calls by outcome and minutes per business', async () => {
    await call('CA10', { startedAt: NOW });
    await call('CA11', { startedAt: NOW });
    await store.endCall('fake', 'CA10', { at: NOW, durationSeconds: 150 });
    const source = new ReceptionistAnalyticsSource({ register: vi.fn() } as never, dataSource);
    const facts = await source.factsFor(daysAgo(1), new Date(NOW.getTime() + DAY));
    const calls = facts.filter((fact) => fact.metric === 'receptionist.calls');
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subjectId: BUSINESS,
          dimKey: 'type',
          dimValue: 'abandoned',
          value: 1,
        }),
        expect.objectContaining({
          subjectId: BUSINESS,
          dimKey: 'type',
          dimValue: 'open',
          value: 1,
        }),
      ]),
    );
    expect(facts.filter((fact) => fact.metric === 'receptionist.call_minutes')).toEqual(
      expect.arrayContaining([expect.objectContaining({ subjectId: BUSINESS, value: 3 })]),
    );
  });
});

describe('the retention job against PostgreSQL (P99a · AIP-1)', () => {
  it('deletes due recordings at the provider, erases old finished calls’ words, and repeats as a no-op', async () => {
    const fresh = await call('R1', { startedAt: daysAgo(5), status: 'completed' });
    const month = await call('R2', { startedAt: daysAgo(40), status: 'completed' });
    const quarter = await call('R3', { startedAt: daysAgo(100), status: 'completed' });
    const live = await call('R4', { startedAt: daysAgo(200), status: 'in_progress' });
    for (const ref of ['R1', 'R2', 'R3']) await store.setRecording('fake', ref, `RE-${ref}`);
    await store.advanceCall(quarter.id, 0, {
      state: STATE,
      language: 'en-US',
      lastActions: [],
      outcome: 'message',
      callerName: 'Sam',
      message: 'Call me',
      lead: [{ question: 'Q', answer: 'A' }],
      links: ['appointment'],
      skills: [],
      transferred: false,
    });

    const config = new FakeConfigStore({ 'receptionist.telephony_providers': ['fake'] } as never);
    const telephony = new FakeTelephony();
    const registry = new TelephonyRegistry(config as never);
    registry.register(telephony);
    const records = new ReceptionistRecordsService(
      store,
      {} as never,
      registry,
      config as never,
      null,
    );

    expect(await records.sweepRetention(NOW, 500)).toEqual({
      recordingsDeleted: 2,
      recordingsLeft: 0,
      callsRedacted: 1,
    });
    expect(telephony.deletedRecordings).toEqual(['RE-R3', 'RE-R2']);

    const read = async (id: string) => (await store.callById(id))!;
    expect((await read(fresh.id)).recordingDeletedAt).toBeNull();
    expect((await read(month.id)).recordingDeletedAt).not.toBeNull();
    expect(await read(quarter.id)).toMatchObject({
      state: null,
      lastActions: [],
      callerName: null,
      message: null,
      lead: [],
      transcript: null,
      summary: null,
      callerPhoneEncrypted: null,
      callerIndex: null,
      outcome: 'message',
      links: ['appointment'],
    });
    expect((await read(quarter.id)).redactedAt).not.toBeNull();
    expect((await read(live.id)).redactedAt).toBeNull();

    // An erased call cannot be written to again.
    expect(await store.setSummary(quarter.id, 'x', 'y', NOW)).toBe(false);
    expect(
      await store.advanceCall(quarter.id, 1, {
        state: STATE,
        language: 'en-US',
        lastActions: [],
        outcome: 'answered',
        callerName: 'x',
        message: null,
        lead: [],
        links: [],
        skills: [],
        transferred: false,
      }),
    ).toBe(false);

    expect(await records.sweepRetention(NOW, 500)).toEqual({
      recordingsDeleted: 0,
      recordingsLeft: 0,
      callsRedacted: 0,
    });
  });

  it('takes one batch per run', async () => {
    for (let i = 0; i < 3; i += 1) {
      await call(`B${i}`, {
        startedAt: daysAgo(120 + i),
        status: 'completed',
        index: randomUUID(),
      });
    }
    const records = new ReceptionistRecordsService(
      store,
      {} as never,
      new TelephonyRegistry(new FakeConfigStore() as never),
      new FakeConfigStore() as never,
      null,
    );
    expect((await records.sweepRetention(NOW, 2)).callsRedacted).toBe(2);
    expect((await records.sweepRetention(NOW, 2)).callsRedacted).toBe(1);
  });
});
