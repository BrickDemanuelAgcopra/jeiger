/**
 * `ExperimentsService` over fakes (TASK-105a): exposure logging and the
 * failure posture, and the admin rules that keep an assignment stable.
 *
 * The SQL guards — first arm kept, conversion once and only after exposure,
 * one live experiment per surface — are proved against PostgreSQL in
 * `test/integration/experiments.integration.test.ts`.
 */

import type { ExperimentUpdate, FlagContext } from '@jeiger/contracts';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RedisKeyValue } from '../../../src/infra/redis/redis.types.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import {
  ExperimentsService,
  RUNNING_EXPERIMENTS_CACHE_KEY,
  exposureGuardKey,
} from '../../../src/modules/flags/experiments/experiments.service.js';
import type {
  ExperimentRow,
  ExperimentsStore,
} from '../../../src/modules/flags/experiments/experiments.store.js';
import { ExperimentRejectedError } from '../../../src/modules/flags/experiments/experiments.types.js';
import type { FlagsService } from '../../../src/modules/flags/flags.service.js';

const ALICE = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const NOW = new Date('2026-10-03T12:00:00.000Z');

function row(overrides: Partial<ExperimentRow> = {}): ExperimentRow {
  return {
    key: 'liked_you_layout_2026_10',
    surface: 'liked_you_layout',
    flagKey: 'liked_you',
    name: 'Grid or list',
    description: null,
    state: 'running',
    variants: [
      { key: 'grid', weightBps: 5_000 },
      { key: 'list', weightBps: 5_000 },
    ],
    audience: {},
    trafficPct: 100,
    goal: 'match.created',
    winner: null,
    startedAt: NOW,
    endedAt: null,
    createdBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

class FakeCache implements RedisKeyValue {
  readonly values = new Map<string, string>();
  failing = false;

  async get(key: string): Promise<string | null> {
    if (this.failing) throw new Error('redis down');
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string, _ex: 'EX', _seconds: number, nx?: 'NX') {
    if (this.failing) throw new Error('redis down');
    if (nx === 'NX' && this.values.has(key)) return null;
    this.values.set(key, value);
    return 'OK' as const;
  }

  async del(key: string): Promise<number> {
    if (this.failing) throw new Error('redis down');
    return this.values.delete(key) ? 1 : 0;
  }
}

interface Harness {
  service: ExperimentsService;
  cache: FakeCache;
  rows: Map<string, ExperimentRow>;
  exposures: { key: string; userId: string; variant: string }[];
  store: Record<string, ReturnType<typeof vi.fn>>;
  flagOn: { value: boolean | Error };
  audit: ReturnType<typeof vi.fn>;
}

function harness(initial: ExperimentRow[] = [row()]): Harness {
  const rows = new Map(initial.map((experiment) => [experiment.key, experiment]));
  const exposures: Harness['exposures'] = [];
  const cache = new FakeCache();
  const flagOn: Harness['flagOn'] = { value: true };
  const audit = vi.fn(async () => undefined);

  const store = {
    transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
    running: vi.fn(async () =>
      [...rows.values()].filter((experiment) => experiment.state === 'running'),
    ),
    list: vi.fn(async () => [...rows.values()]),
    get: vi.fn(async (key: string) => rows.get(key) ?? null),
    liveOn: vi.fn(async (_manager: unknown, surface: string, except: string) => {
      const live = [...rows.values()].find(
        (experiment) =>
          experiment.surface === surface &&
          experiment.key !== except &&
          (experiment.state === 'running' || experiment.state === 'paused'),
      );
      return live?.key ?? null;
    }),
    moveTo: vi.fn(
      async (
        _manager: unknown,
        key: string,
        state: ExperimentRow['state'],
        winner: string | null,
      ) => {
        const next = { ...rows.get(key)!, state, winner };
        rows.set(key, next);
        return next;
      },
    ),
    updateFields: vi.fn(async (_manager: unknown, key: string, fields: ExperimentUpdate) => {
      const next = { ...rows.get(key)!, ...fields };
      rows.set(key, next);
      return next;
    }),
    remove: vi.fn(async (_manager: unknown, key: string) => {
      rows.delete(key);
    }),
    expose: vi.fn(async (key: string, userId: string, variant: string) => {
      const existing = exposures.find((entry) => entry.key === key && entry.userId === userId);
      if (existing !== undefined) return existing.variant;
      exposures.push({ key, userId, variant });
      return variant;
    }),
    countsFor: vi.fn(async () => [{ variant: 'list', exposed: 4, converted: 1 }]),
    exposureOf: vi.fn(async () => null),
    markConversions: vi.fn(async () => 0),
  };

  const flags = {
    isOn: vi.fn(async () => {
      if (flagOn.value instanceof Error) throw flagOn.value;
      return flagOn.value;
    }),
  };

  const service = new ExperimentsService(
    store as unknown as ExperimentsStore,
    flags as unknown as FlagsService,
    { record: audit } as unknown as AuditService,
    cache,
  );
  return { service, cache, rows, exposures, store, flagOn, audit };
}

const alice: FlagContext = { userId: ALICE };

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

describe('reading arms', () => {
  it('answers every surface, null where nothing runs', async () => {
    const { service } = harness();
    const assignments = await service.assignments(alice);
    expect(Object.keys(assignments).toSorted()).toEqual([
      'bee_pilot',
      'liked_you_layout',
      'suggest_a_date',
    ]);
    expect(assignments.bee_pilot).toBeNull();
    expect(['grid', 'list']).toContain(assignments.liked_you_layout);
  });

  it('asks the surface’s own flag', async () => {
    const { service, flagOn } = harness();
    flagOn.value = false;
    expect(await service.assignmentFor('liked_you_layout', alice)).toBeNull();
  });

  it('answers the status quo when the flag lookup fails', async () => {
    const { service, flagOn } = harness();
    flagOn.value = new Error('flags down');
    expect(await service.assignmentFor('liked_you_layout', alice)).toBeNull();
  });

  it('reads PostgreSQL when Redis is down', async () => {
    const { service, cache } = harness();
    cache.failing = true;
    expect(await service.assignmentFor('liked_you_layout', alice)).not.toBeNull();
  });

  it('answers the status quo when the running list cannot be read at all', async () => {
    const { service, store } = harness();
    store.running!.mockRejectedValueOnce(new Error('postgres down'));
    expect(await service.assignmentFor('liked_you_layout', alice)).toBeNull();
  });

  it('caches the running list and drops it on a write', async () => {
    const { service, cache, store } = harness();
    await service.assignmentFor('liked_you_layout', alice);
    await service.assignmentFor('liked_you_layout', alice);
    expect(store.running).toHaveBeenCalledTimes(1);
    expect(cache.values.has(RUNNING_EXPERIMENTS_CACHE_KEY)).toBe(true);
    await service.transition('liked_you_layout_2026_10', { action: 'pause' }, null);
    expect(cache.values.has(RUNNING_EXPERIMENTS_CACHE_KEY)).toBe(false);
  });
});

describe('exposure logging', () => {
  it('records the arm the server computed, once per hour', async () => {
    const { service, exposures, store } = harness();
    const expected = await service.assignmentFor('liked_you_layout', alice);
    expect(await service.expose('liked_you_layout', alice)).toBe(expected);
    expect(await service.expose('liked_you_layout', alice)).toBe(expected);
    expect(exposures).toEqual([
      { key: 'liked_you_layout_2026_10', userId: ALICE, variant: expected },
    ]);
    expect(store.expose).toHaveBeenCalledTimes(1);
  });

  it('records nothing for a person in no arm', async () => {
    const { service, flagOn, store } = harness();
    flagOn.value = false;
    expect(await service.expose('liked_you_layout', alice)).toBeNull();
    expect(await service.expose('bee_pilot', alice)).toBeNull();
    expect(await service.expose('liked_you_layout', {})).toBeNull();
    expect(store.expose).not.toHaveBeenCalled();
  });

  it('records nothing while paused', async () => {
    const { service, store } = harness([row({ state: 'paused' })]);
    expect(await service.expose('liked_you_layout', alice)).toBeNull();
    expect(store.expose).not.toHaveBeenCalled();
  });

  it('answers the status quo and frees the guard when the write fails', async () => {
    const { service, store, cache } = harness();
    store.expose!.mockRejectedValueOnce(new Error('postgres down'));
    expect(await service.expose('liked_you_layout', alice)).toBeNull();
    expect(cache.values.has(exposureGuardKey('liked_you_layout_2026_10', ALICE))).toBe(false);
    expect(await service.expose('liked_you_layout', alice)).not.toBeNull();
    expect(store.expose).toHaveBeenCalledTimes(2);
  });

  it('writes anyway when the guard cannot be asked', async () => {
    const { service, store, cache } = harness();
    await service.assignmentFor('liked_you_layout', alice); // fill the cache first
    cache.failing = true;
    expect(await service.expose('liked_you_layout', alice)).not.toBeNull();
    expect(store.expose).toHaveBeenCalledTimes(1);
  });
});

const update = (overrides: Partial<ExperimentUpdate> = {}): ExperimentUpdate => ({
  name: 'Renamed',
  description: null,
  variants: [
    { key: 'grid', weightBps: 5_000 },
    { key: 'list', weightBps: 5_000 },
  ],
  audience: { countries: ['GB'] },
  trafficPct: 40,
  goal: 'match.created',
  ...overrides,
});

describe('admin rules', () => {
  it('lets a running experiment change who is in, audited', async () => {
    const { service, audit } = harness();
    const updated = await service.update('liked_you_layout_2026_10', update(), 'admin-1');
    expect(updated.trafficPct).toBe(40);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'experiment.update', actorId: 'admin-1' }),
      {},
    );
  });

  it('freezes the arms and the goal once started', async () => {
    const { service } = harness();
    await expect(
      service.update(
        'liked_you_layout_2026_10',
        update({
          variants: [
            { key: 'grid', weightBps: 9_000 },
            { key: 'list', weightBps: 1_000 },
          ],
        }),
        null,
      ),
    ).rejects.toMatchObject({ reason: 'frozen' });
    await expect(
      service.update('liked_you_layout_2026_10', update({ goal: null }), null),
    ).rejects.toMatchObject({ reason: 'frozen' });
  });

  it('lets a draft change its arms, but only to ones the surface knows', async () => {
    const { service } = harness([row({ state: 'draft', startedAt: null })]);
    await service.update(
      'liked_you_layout_2026_10',
      update({
        variants: [
          { key: 'grid', weightBps: 9_000 },
          { key: 'list', weightBps: 1_000 },
        ],
      }),
      null,
    );
    await expect(
      service.update(
        'liked_you_layout_2026_10',
        update({
          variants: [
            { key: 'grid', weightBps: 5_000 },
            { key: 'carousel', weightBps: 5_000 },
          ],
        }),
        null,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses to edit a concluded experiment', async () => {
    const { service } = harness([row({ state: 'concluded', endedAt: NOW })]);
    await expect(service.update('liked_you_layout_2026_10', update(), null)).rejects.toMatchObject({
      reason: 'concluded',
    });
  });

  it('walks the state machine and refuses a step it has not got', async () => {
    const { service } = harness([row({ state: 'draft', startedAt: null })]);
    await expect(
      service.transition('liked_you_layout_2026_10', { action: 'pause' }, null),
    ).rejects.toMatchObject({ reason: 'invalid_transition' });
    expect(
      (await service.transition('liked_you_layout_2026_10', { action: 'start' }, null)).state,
    ).toBe('running');
  });

  it('refuses a second live experiment on one surface', async () => {
    const { service } = harness([
      row(),
      row({ key: 'liked_you_layout_2027_01', state: 'draft', startedAt: null }),
    ]);
    await expect(
      service.transition('liked_you_layout_2027_01', { action: 'start' }, null),
    ).rejects.toMatchObject({ reason: 'surface_busy' });
  });

  it('takes a winner that is one of the arms', async () => {
    const { service } = harness();
    await expect(
      service.transition('liked_you_layout_2026_10', { action: 'conclude', winner: 'stack' }, null),
    ).rejects.toMatchObject({ reason: 'invalid' });
    const concluded = await service.transition(
      'liked_you_layout_2026_10',
      { action: 'conclude', winner: 'list' },
      null,
    );
    expect(concluded).toMatchObject({ state: 'concluded', winner: 'list' });
  });

  it('deletes a draft and nothing that has run', async () => {
    const { service, rows } = harness([
      row(),
      row({ key: 'draft_one', state: 'draft', startedAt: null }),
    ]);
    await expect(service.remove('liked_you_layout_2026_10', null)).rejects.toBeInstanceOf(
      ExperimentRejectedError,
    );
    await service.remove('draft_one', null);
    expect(rows.has('draft_one')).toBe(false);
  });

  it('reports every arm, with no rate for one nobody saw', async () => {
    const { service } = harness();
    const results = await service.results('liked_you_layout_2026_10');
    expect(results.control).toBe('grid');
    expect(results.variants).toEqual([
      { variant: 'grid', weightBps: 5_000, exposed: 0, converted: 0, conversionRate: null },
      { variant: 'list', weightBps: 5_000, exposed: 4, converted: 1, conversionRate: 0.25 },
    ]);
  });

  it('explains which gate kept a person out', async () => {
    const { service, flagOn } = harness();
    flagOn.value = false;
    expect(
      await service.explain('liked_you_layout_2026_10', { userId: ALICE, country: 'GB' }),
    ).toMatchObject({ variant: null, excludedBy: 'flag', exposure: null });
  });

  it('answers not_found for an unknown key', async () => {
    const { service } = harness();
    await expect(service.results('nope')).rejects.toMatchObject({ reason: 'not_found' });
  });
});
