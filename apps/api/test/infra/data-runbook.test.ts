/**
 * The data-plane runbook carries a copy of a document a script writes, so the
 * owner can apply it on jeiger-1 with no checkout (TASK-108m path (b)). A copy
 * is a second source of truth, and this is what keeps it the same one.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (path: string): string =>
  readFileSync(resolve(repoRoot, path), 'utf8').replaceAll('\r\n', '\n');

/** The body of the first `<<'JSON'` heredoc after `opener`, up to its `JSON` line. */
const heredocAfter = (text: string, opener: string): string => {
  const start = text.indexOf(opener);
  expect(start, opener).toBeGreaterThanOrEqual(0);
  const body = text.indexOf('\n', start) + 1;
  const end = text.indexOf('\nJSON\n', body);
  expect(end, `${opener} closes`).toBeGreaterThan(body);
  return text.slice(body, end);
};

describe('data-plane runbook — the jeiger-media policy (TASK-108m)', () => {
  it('pastes exactly the policy provision.sh writes', () => {
    const script = heredocAfter(
      read('infra/k8s/data/base/minio/provision.sh'),
      "cat > /tmp/policy-media.json <<'JSON'",
    );
    const runbook = heredocAfter(
      read('infra/k8s/data/docs/RUNBOOK.md'),
      "sh -c 'cat > /tmp/policy-media.json' <<'JSON'",
    );
    expect(runbook).toBe(script);
    // And it is the document with the metadata grant, not an older one.
    expect(JSON.parse(runbook)).toMatchObject({
      Statement: [
        {},
        {},
        {
          Action: ['s3:GetBucketPolicy', 's3:GetBucketPolicyStatus'],
          Resource: ['arn:aws:s3:::media-private', 'arn:aws:s3:::media-public'],
        },
      ],
    });
  });

  it('reaches the cluster the way the owner does on jeiger-1', () => {
    expect(read('infra/k8s/data/docs/RUNBOOK.md')).toContain('k() { sudo k3s kubectl "$@"; }');
  });
});
