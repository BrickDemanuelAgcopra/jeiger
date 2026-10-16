/**
 * TASK-108z · PDD §17 · the v0.6.0 gate: Alertmanager's credentials are sealed.
 *
 * 01-install.sh takes the ROUTING (addresses, relay, channel) from the
 * committed config/alerting.<env>.env and the CREDENTIALS from the committed
 * SealedSecret, unless both are in the environment. The functions run here, the
 * way harden-vps.test.ts runs its own, against a temp tree and a stub `kube`
 * that records every call, so "the sealed path never writes a plain credential
 * Secret" is checked on the script's own text.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../../../..');
const install = readFileSync(resolve(repo, 'infra/observability/01-install.sh'), 'utf8').replaceAll(
  '\r\n',
  '\n',
);
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;

function fn(name: string): string {
  const start = install.indexOf(`${name}() {`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return install.slice(start, install.indexOf('\n}\n', start) + 3);
}

/** The two readonly paths, exactly as the script spells them. */
function pathLines(): string {
  return install
    .split('\n')
    .filter((line) => /^readonly (ALERTING_ENV_FILE|SEALED_CREDENTIALS)=/.test(line))
    .join('\n');
}

const ROUTING = [
  "ALERT_EMAIL_TO='oncall@example.com'",
  "ALERT_EMAIL_FROM='alerts@example.com'",
  "ALERT_SMTP_SMARTHOST='smtp.gmail.com:587'",
  "ALERT_SMTP_USERNAME='alerts@example.com'",
  "ALERT_SLACK_CHANNEL='#jeiger-alerts'",
];

interface Tree {
  obs: string;
}
function tree(routing: string[] | undefined, sealed: boolean): Tree {
  const root = mkdtempSync(join(tmpdir(), 'alerting-'));
  const obs = join(root, 'observability');
  mkdirSync(join(obs, 'config'), { recursive: true });
  mkdirSync(join(root, 'k8s/secrets/observability'), { recursive: true });
  if (routing) writeFileSync(join(obs, 'config/alerting.prod.env'), `${routing.join('\n')}\n`);
  if (sealed) {
    writeFileSync(
      join(root, 'k8s/secrets/observability/alertmanager-credentials.sealedsecret.yaml'),
      'kind: SealedSecret\n',
    );
  }
  return { obs };
}

/** Runs `body` after the script's own functions, with a stub kube logging to stderr. */
function run(
  t: Tree,
  body: string,
  env: Record<string, string> = {},
): { status: number | null; out: string; kube: string[] } {
  const result = spawnSync('bash', [], {
    input: [
      'set -euo pipefail',
      'die() { printf "die: %s\\n" "$*"; exit 1; }',
      'log() { :; }',
      'warn() { printf "warn: %s\\n" "$*"; }',
      'hostpath() { printf "%s" "$1"; }',
      'retry() { shift 2; [[ $1 == -- ]] && shift; "$@"; }',
      // The stub cluster: an unsealed SealedSecret-owned Secret once applied.
      'kube() { printf "kube %s\\n" "$*" >&2; case "$*" in *ownerReferences*) [[ -f "$OBS_DIR/applied" ]] && printf alertmanager-credentials ;; *jsonpath={.data.*) [[ -f "$OBS_DIR/applied" || -n ${PLAIN_DATA-} ]] && printf eA== ;; "apply -f "*sealedsecret.yaml) touch "$OBS_DIR/applied" ;; esac; return 0; }',
      `OBS_DIR='${t.obs}' JEIGER_ENV=prod OBS_NAMESPACE=observability`,
      'ALERT_VARS=(ALERT_EMAIL_TO ALERT_EMAIL_FROM ALERT_SMTP_SMARTHOST ALERT_SMTP_USERNAME ALERT_SLACK_CHANNEL)',
      pathLines(),
      ...[
        'load_alerting_env',
        'credentials_source',
        'alerting_configured',
        'sealed_credentials_ready',
        'apply_sealed_credentials',
      ].map(fn),
      body,
    ].join('\n'),
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '', ...env },
  });
  return {
    status: result.status,
    out: result.stdout,
    kube: result.stderr.split('\n').filter((line) => line.startsWith('kube ')),
  };
}

describe('01-install.sh: where Alertmanager’s routing and credentials come from', () => {
  it.skipIf(!hasBash)(
    'prod: routing from the committed file, credentials from the SealedSecret',
    () => {
      const r = run(
        tree(ROUTING, true),
        'load_alerting_env; alerting_configured && credentials_source',
      );
      expect(r.status).toBe(0);
      expect(r.out).toBe('sealed');
    },
  );

  it.skipIf(!hasBash)('the environment wins over the file, value by value', () => {
    const r = run(
      tree(ROUTING, true),
      'load_alerting_env; printf "%s" "$ALERT_EMAIL_TO $ALERT_SLACK_CHANNEL"',
      {
        ALERT_EMAIL_TO: 'me@example.org',
      },
    );
    expect(r.out).toBe('me@example.org #jeiger-alerts');
  });

  it.skipIf(!hasBash)('credentials in the environment are used before the SealedSecret', () => {
    const r = run(tree(ROUTING, true), 'load_alerting_env; credentials_source', {
      ALERT_SMTP_PASSWORD: 'x',
      ALERT_SLACK_WEBHOOK_URL: 'https://hooks.slack.invalid/x',
    });
    expect(r.out).toBe('env');
  });

  it.skipIf(!hasBash)('refuses a routing file that carries a credential', () => {
    const r = run(tree([...ROUTING, "ALERT_SMTP_PASSWORD='hunter2'"], true), 'load_alerting_env');
    expect(r.status).toBe(1);
    expect(r.out).toContain('a credential is sealed, never committed');
    expect(r.out).not.toContain('hunter2');
  });

  it.skipIf(!hasBash)(
    'no SealedSecret and no environment credentials: not configured (degraded)',
    () => {
      const r = run(
        tree(ROUTING, false),
        'load_alerting_env; alerting_configured && echo yes || echo no',
      );
      expect(r.out.trim()).toBe('no');
    },
  );

  it.skipIf(!hasBash)(
    'the sealed path takes over the plain Secret, applies the seal, and writes no credential itself',
    () => {
      const r = run(tree(ROUTING, true), 'apply_sealed_credentials && echo unsealed');
      expect(r.status).toBe(0);
      expect(r.out.trim()).toBe('unsealed');
      const annotate = r.kube.findIndex((c) =>
        c.includes(
          'annotate secret alertmanager-credentials sealedsecrets.bitnami.com/managed=true',
        ),
      );
      const apply = r.kube.findIndex((c) =>
        /^kube apply -f .*alertmanager-credentials\.sealedsecret\.yaml$/.test(c),
      );
      expect(annotate).toBeGreaterThanOrEqual(0);
      expect(apply).toBeGreaterThan(annotate);
      expect(r.kube.some((c) => c.includes('create secret generic alertmanager-credentials'))).toBe(
        false,
      );
    },
  );

  it.skipIf(!hasBash)('a plain Secret with data is not an unsealed SealedSecret', () => {
    // What a degraded or env install leaves: the data is there, no SealedSecret owns it.
    const r = run(tree(ROUTING, true), 'sealed_credentials_ready && echo ready || echo not', {
      PLAIN_DATA: '1',
    });
    expect(r.out.trim()).toBe('not');
  });

  it('the degraded branch never overwrites an unsealed SealedSecret', () => {
    const degraded = install.slice(install.indexOf("warn 'ALERT_* are not all set"));
    const guard = degraded.indexOf('if sealed_credentials_ready; then');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(degraded.indexOf('--from-literal=smtp-password='));
  });
});
