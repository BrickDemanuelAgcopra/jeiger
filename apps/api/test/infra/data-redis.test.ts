/**
 * TASK-108r · the Redis Sentinel container: what its probes cost and mean.
 *
 * At a 100m limit the sentinel spent most of its CPU forking its own probes
 * (`sh -c 'redis-cli … | grep -q PONG'`, every 15 s, twice), was throttled in a
 * third to two fifths of all CFS periods, stalled into TILT and was restarted
 * by liveness. Each probe is now one `redis-cli -e` — `-e` because redis-cli
 * 8.10.1 exits 0 on an error reply without it (measured), so a bare
 * `redis-cli ping` would pass on NOAUTH and the readiness check would pass on
 * "No such master".
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';

interface Container {
  name: string;
  resources?: { requests?: Record<string, string>; limits?: Record<string, string> };
  livenessProbe?: { exec?: { command: string[] } };
  readinessProbe?: { exec?: { command: string[] } };
}

const manifest = resolve(
  import.meta.dirname,
  '../../../../infra/k8s/data/base/redis/statefulset.yaml',
);
const set = parseAllDocuments(readFileSync(manifest, 'utf8'))
  .map(
    (doc) =>
      doc.toJS() as {
        kind?: string;
        spec?: { template?: { spec?: { containers?: Container[] } } };
      } | null,
  )
  .find((doc) => doc?.kind === 'StatefulSet');
const sentinel = set?.spec?.template?.spec?.containers?.find(
  (container) => container.name === 'sentinel',
);

describe('Redis Sentinel container (TASK-108r)', () => {
  it('probes with a single redis-cli -e, no shell, no pipe', () => {
    expect(sentinel?.livenessProbe?.exec?.command).toEqual([
      'redis-cli',
      '-e',
      '-h',
      '127.0.0.1',
      '-p',
      '26379',
      'ping',
    ]);
    expect(sentinel?.readinessProbe?.exec?.command).toEqual([
      'redis-cli',
      '-e',
      '-h',
      '127.0.0.1',
      '-p',
      '26379',
      'sentinel',
      'master',
      'jeiger',
    ]);
  });

  it('has room to run: a 500m limit over an unchanged 20m request', () => {
    expect(sentinel?.resources?.limits?.['cpu']).toBe('500m');
    expect(sentinel?.resources?.requests?.['cpu']).toBe('20m');
  });
});
