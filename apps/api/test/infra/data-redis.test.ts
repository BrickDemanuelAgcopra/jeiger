/**
 * TASK-108r · the Redis Sentinel container's CPU limit.
 *
 * At 100m the sentinel was throttled in 26–40% of all CFS periods, its event
 * loop stalled past the 2 s TILT threshold, and liveness restarted it (prod
 * redis-0 136, staging redis-2 130). The limit is 500m; the request is
 * unchanged, so nothing more is reserved. `data-plane-quota.test.ts` holds both
 * data namespaces to the extra +1.2 CPU of limits.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';

interface Container {
  name: string;
  resources?: { requests?: Record<string, string>; limits?: Record<string, string> };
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
  it('has room to run: a 500m limit over an unchanged 20m request', () => {
    expect(sentinel?.resources?.limits?.['cpu']).toBe('500m');
    expect(sentinel?.resources?.requests?.['cpu']).toBe('20m');
  });
});
