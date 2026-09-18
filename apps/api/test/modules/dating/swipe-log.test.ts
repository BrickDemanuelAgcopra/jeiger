/**
 * `swipe_actions` is append-only by the absence of a code path
 * (P66 · `DATE-1`; ADR-074 §1; the P58 rule for a log in a store with no
 * constraints).
 *
 * In Cassandra an INSERT at an existing key is an upsert, so "append-only"
 * cannot be a database guarantee; it is the absence of any UPDATE, DELETE or
 * TRUNCATE against the two tables anywhere in the module — with one named
 * exception, `AUTH-6` erasure in the data-rights contributor, which may
 * DELETE by full primary key and nothing else. This file greps for it.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { swipeActionsMigration } from '../../../src/migrations/cql/swipe-actions.js';
import { SwipeLogService } from '../../../src/modules/dating/swipes/swipe-log.service.js';
import { ALICE, VIEWER } from './support/dating-fakes.js';
import { FakeKeyspaceClient } from './support/swipe-fakes.js';

const MODULE_DIR = 'src/modules/dating';
const ERASURE_FILE = join(MODULE_DIR, 'dating-data-rights.contributor.ts');
/** A statement against either table — a mention in a comment does not count. */
const STATEMENT = /\b(INTO|FROM)\s+(SWIPE_ACTIONS|SWIPES_BY_TARGET)\b/u;

function moduleSources(): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) sources.set(path, readFileSync(path, 'utf8'));
    }
  };
  walk(MODULE_DIR);
  return sources;
}

const build = () => {
  const client = new FakeKeyspaceClient();
  const service = new SwipeLogService({ for: () => client } as never);
  return { client, service };
};

describe('the log offers no way to change an entry', () => {
  it('exposes exactly append and historyOf', () => {
    const methods = Object.getOwnPropertyNames(SwipeLogService.prototype).filter(
      (name) => name !== 'constructor',
    );
    expect(methods.toSorted()).toEqual(['append', 'historyOf']);
  });

  it('has no update, delete or truncate against either table anywhere but erasure', () => {
    const offenders: string[] = [];
    for (const [path, source] of moduleSources()) {
      const upper = source.toUpperCase();
      const mutates =
        /\b(UPDATE|DELETE\s+FROM|TRUNCATE)\b[\s\S]{0,60}(SWIPE_ACTIONS|SWIPES_BY_TARGET)/u;
      if (mutates.test(upper) && path !== ERASURE_FILE) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });

  it('and erasure deletes by full primary key or by partition, never updates or truncates', () => {
    const upper = readFileSync(ERASURE_FILE, 'utf8').toUpperCase();
    expect(upper).not.toMatch(/\bUPDATE\b[\s\S]{0,60}(SWIPE_ACTIONS|SWIPES_BY_TARGET)/u);
    expect(upper).not.toMatch(/\bTRUNCATE\b/u);
    const deletes =
      upper.match(/DELETE\s+FROM\s+(SWIPE_ACTIONS|SWIPES_BY_TARGET)\s+WHERE[^`]*/gu) ?? [];
    expect(deletes.length).toBe(4);
    for (const statement of deletes)
      expect(statement).toMatch(/WHERE\s+(ACTOR_ID|TARGET_ID)\s*=\s*\?/u);
  });

  it('never reaches the driver client, which would be a way around all of this', () => {
    const offenders: string[] = [];
    for (const [path, source] of moduleSources()) {
      if (source.includes('.client') && source.includes('cassandra')) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });

  it('issues statements against the two tables from exactly two files', () => {
    const files = [...moduleSources()]
      .filter(([, source]) => STATEMENT.test(source.toUpperCase()))
      .map(([path]) => path.replaceAll('\\', '/'))
      .toSorted();
    expect(files).toEqual([
      'src/modules/dating/dating-data-rights.contributor.ts',
      'src/modules/dating/swipes/swipe-log.service.ts',
    ]);
  });
});

describe('the tables are shaped for the two readers', () => {
  it('partitions by actor and by target, newest first, with a server-side timeuuid', () => {
    const cql = swipeActionsMigration.cql;
    expect(cql).toContain('PRIMARY KEY ((actor_id), ts, action_id)');
    expect(cql).toContain('PRIMARY KEY ((target_id), ts, action_id)');
    expect(cql.match(/CLUSTERING ORDER BY \(ts DESC, action_id ASC\)/gu)).toHaveLength(2);
    expect(cql).toContain('action_id timeuuid');
  });

  it('sets no TTL and carries no address column', () => {
    expect(swipeActionsMigration.cql).not.toMatch(/default_time_to_live/iu);
    // The table comments say "no IP address"; the columns must agree.
    const columns = swipeActionsMigration.cql.replaceAll(/comment = '[^']*'/gu, '');
    expect(columns).not.toMatch(/\b(ip|ip_address|user_agent|address)\b/iu);
    expect(columns).toMatch(/region\s+text/u);
  });
});

describe('appending', () => {
  const at = new Date('2026-09-17T12:00:00.000Z');

  it('writes both rows in one batch under one timeuuid minted server-side, never now() per statement', async () => {
    const { client, service } = build();
    await service.append({ actorId: VIEWER, targetId: ALICE, kind: 'like', region: 'DE', at });

    // `now()` is evaluated per statement inside a batch (PRD §12 q380), so the
    // id is minted once and bound to both rows — or erasure could never find
    // the twin row through the other table.
    expect(client.statements[0]?.cql).toBe('SELECT now() AS id FROM system.local');
    expect(client.batches).toHaveLength(1);
    const [byActor, byTarget] = client.batches[0]!;
    const id = '00000001-b2ff-11f1-8ee5-8f3d5cec6913';
    expect(byActor?.query).toContain('INSERT INTO swipe_actions');
    expect(byActor?.query).not.toContain('now()');
    expect(byActor?.params).toEqual([VIEWER, at, id, ALICE, 'like', 'DE']);
    expect(byTarget?.query).toContain('INSERT INTO swipes_by_target');
    expect(byTarget?.query).not.toContain('now()');
    expect(byTarget?.params).toEqual([ALICE, at, id, VIEWER, 'like']);
  });

  it('records a backtrack as a row of its own', async () => {
    const { client, service } = build();
    await service.append({ actorId: VIEWER, targetId: ALICE, kind: 'backtrack', region: null, at });
    expect(client.batches[0]?.[0]?.params).toEqual([
      VIEWER,
      at,
      '00000001-b2ff-11f1-8ee5-8f3d5cec6913',
      ALICE,
      'backtrack',
      null,
    ]);
  });

  it('never throws when Cassandra is unreachable', async () => {
    const { client, service } = build();
    client.failing = true;
    await expect(
      service.append({ actorId: VIEWER, targetId: ALICE, kind: 'pass', region: null, at }),
    ).resolves.toBeUndefined();
  });

  it('reads the actor partition only for the export, mapping what the row holds', async () => {
    const { client, service } = build();
    client.answers = [
      { get: (name: string) => ({ ts: at, target_id: ALICE, action: 'pass' })[name] },
    ];
    expect(await service.historyOf(VIEWER)).toEqual([
      { at: at.toISOString(), targetId: ALICE, kind: 'pass' },
    ]);
    expect(client.statements[0]?.cql).toContain('FROM swipe_actions WHERE actor_id = ?');
    expect(client.statements[0]?.cql).not.toContain('swipes_by_target');
  });
});
