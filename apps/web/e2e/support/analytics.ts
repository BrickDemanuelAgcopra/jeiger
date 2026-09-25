/**
 * What `analytics_events` holds for one subject (P89 · TASK-089b).
 *
 * A beacon's only observable effect is a Cassandra row: the page renders
 * nothing and `sendBeacon` answers nobody. So the spec reads the table the
 * way an operator would, with `cqlsh` inside the local store's container —
 * the suite needs no Cassandra driver of its own, and a row is proof the whole
 * path ran (browser → BFF with the edge headers → API → store).
 *
 * Local only, like every fixture here: `CASSANDRA_USERNAME`/`CASSANDRA_PASSWORD`
 * come from `apps/api/.env` and the container is `jeiger-local-cassandra`.
 */

import { execFileSync } from 'node:child_process';

const CONTAINER = process.env['CASSANDRA_CONTAINER'] ?? 'jeiger-local-cassandra';
const KEYSPACE = process.env['CASSANDRA_KEYSPACE_ANALYTICS'] ?? 'jeiger_analytics';

export const CASSANDRA_REQUIRED =
  'Needs the local Cassandra container and its credentials: export CASSANDRA_USERNAME and ' +
  'CASSANDRA_PASSWORD from apps/api/.env (the container is jeiger-local-cassandra).';

function cql(statement: string): string {
  return execFileSync(
    'docker',
    [
      'exec',
      CONTAINER,
      'cqlsh',
      '-u',
      process.env['CASSANDRA_USERNAME'] ?? '',
      '-p',
      process.env['CASSANDRA_PASSWORD'] ?? '',
      '-e',
      statement,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 },
  );
}

export function cassandraIsLocal(): boolean {
  if (process.env['CASSANDRA_PASSWORD'] === undefined) return false;
  try {
    cql('SELECT now() FROM system.local');
    return true;
  } catch {
    return false;
  }
}

export interface RecordedEvent {
  readonly entityId: string;
  readonly properties: Readonly<Record<string, string>>;
}

/** Every `eventType` row for `entityId` in the UTC hours from `since` to now. */
export function recordedEvents(eventType: string, entityId: string, since: Date): RecordedEvent[] {
  const hours: Date[] = [];
  for (let at = since.getTime() - 3_600_000; at <= Date.now() + 3_600_000; at += 3_600_000) {
    hours.push(new Date(at));
  }
  const found: RecordedEvent[] = [];
  for (const hour of hours) {
    const day = hour.toISOString().slice(0, 10);
    const output = cql(
      `SELECT entity_id, properties FROM ${KEYSPACE}.analytics_events ` +
        `WHERE day = '${day}' AND hour = ${hour.getUTCHours()} AND event_type = '${eventType}'`,
    );
    for (const line of output.split(/\r?\n/u)) {
      const [id, map] = line.split('|').map((cell) => cell.trim());
      if (id !== entityId || map === undefined) continue;
      const properties: Record<string, string> = {};
      for (const [, key, value] of map.matchAll(/'([^']*)':\s*'([^']*)'/gu)) {
        if (key !== undefined && value !== undefined) properties[key] = value;
      }
      found.push({ entityId: id, properties });
    }
  }
  return found;
}
