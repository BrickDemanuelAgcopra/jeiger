/**
 * TASK-108z · PDD §17 · the forfeit alert pages on a NEW failure, per
 * environment, and staging never pages (prod operator, 2026-10-17).
 *
 * Two real tools, at the versions prod runs, in Docker:
 *
 *  - `promtool test rules` over infra/observability/alerts/tests/*.promtool.yaml,
 *    against the groups of alerts/queues.rules.yaml with their annotations
 *    removed (prose that promtool would compare verbatim).
 *  - `amtool config routes test` over config/alertmanager.yaml.tmpl rendered as
 *    01-install.sh renders it, for the routes a staging alert must take.
 *
 * Skipped where Docker is not running; CI's runners have it.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';

const repo = resolve(import.meta.dirname, '../../../..');
const obs = resolve(repo, 'infra/observability');

/** The images prod runs (read from the live pods, 2026-10-16/17). */
const PROMETHEUS = 'quay.io/prometheus/prometheus:v3.14.0-distroless';
const ALERTMANAGER = 'quay.io/prometheus/alertmanager:v0.34.0';

const hasDocker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;

/**
 * The images run as `nobody`, and `mkdtemp` makes a 0700 directory owned by
 * whoever runs the tests: on a Linux runner the container then reads
 * "permission denied" (CI, #76's first run; Docker Desktop ignores modes, so
 * Windows never showed it). Run as the host's own user where there is one, and
 * open the directory as well.
 *
 * `--quiet` because the first case on a fresh runner pulls the image, and the
 * pull's "Status: Downloaded newer image" line followed amtool's answer into
 * the output (#76's second run); `stdout` is the tool's answer alone.
 */
function docker(
  image: string,
  mount: string,
  args: string[],
): { status: number | null; stdout: string; out: string } {
  chmodSync(mount, 0o755);
  const user =
    process.getuid && process.getgid ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--quiet',
      ...user,
      '-v',
      `${mount}:/work:ro`,
      '-w',
      '/work',
      '--entrypoint',
      args[0] ?? '',
      image,
      ...args.slice(1),
    ],
    { encoding: 'utf8', timeout: 180_000 },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    out: `${result.stdout}${result.stderr}`,
  };
}

interface RuleGroup {
  name: string;
  rules: Record<string, unknown>[];
}

/** The PrometheusRule's groups, as a plain rule file, annotations removed. */
function ruleFileOf(path: string): string {
  const crd = parse(readFileSync(path, 'utf8').replaceAll('${OBS_NAMESPACE}', 'observability')) as {
    spec: { groups: RuleGroup[] };
  };
  for (const group of crd.spec.groups) {
    for (const rule of group.rules) delete rule['annotations'];
  }
  return stringify({ groups: crd.spec.groups });
}

/** Every promtool test file, and the queue alert each one holds (TASK-108z). */
const PROMTOOL_FILES = [
  [
    'game-forfeit.promtool.yaml',
    'pages on a new failure per environment, never on a failed set that is only kept or trimmed',
  ],
  [
    'dead-letter.promtool.yaml',
    'raises one dead-letter alert per environment and queue, never merging prod into staging',
  ],
  [
    'backlog-exporter.promtool.yaml',
    'raises the backlog and exporter-absent alerts per environment, a staging one never as prod',
  ],
] as const;

describe.skipIf(!hasDocker)('the queue alerts, under promtool', () => {
  it('runs every tests/*.promtool.yaml file, so a new one cannot be forgotten', () => {
    const onDisk = readdirSync(join(obs, 'alerts/tests'))
      .filter((name) => name.endsWith('.promtool.yaml'))
      .toSorted();
    expect(onDisk).toEqual(PROMTOOL_FILES.map(([file]) => file).toSorted());
  });

  it.each(PROMTOOL_FILES)(
    '%s: %s',
    (file) => {
      const work = mkdtempSync(join(tmpdir(), 'promtool-'));
      writeFileSync(join(work, 'rules.yaml'), ruleFileOf(join(obs, 'alerts/queues.rules.yaml')));
      writeFileSync(join(work, file), readFileSync(join(obs, 'alerts/tests', file), 'utf8'));
      const r = docker(PROMETHEUS, work, ['promtool', 'test', 'rules', file]);
      expect(r.out).toContain('SUCCESS');
      expect(r.status, r.out).toBe(0);
    },
    200_000,
  );
});

describe.skipIf(!hasDocker)('Alertmanager routing: staging never pages', () => {
  const values: Record<string, string> = {
    ALERT_EMAIL_TO: 'oncall@example.com',
    ALERT_EMAIL_FROM: 'alerts@example.com',
    ALERT_SMTP_SMARTHOST: 'smtp.gmail.com:587',
    ALERT_SMTP_USERNAME: 'alerts@example.com',
    ALERT_TELEGRAM_CHAT_ID: '-5430869167',
  };
  const rendered = readFileSync(join(obs, 'config/alertmanager.yaml.tmpl'), 'utf8').replaceAll(
    /\$\{([A-Z_]+)\}/g,
    (_, name: string) => values[name] ?? '',
  );

  it.each([
    ['severity=page k8s_namespace_name=prod alertname=JeigerGameTimerJobsFailing', 'jeiger-page'],
    [
      'severity=page k8s_namespace_name=staging alertname=JeigerGameTimerJobsFailing',
      'jeiger-ticket',
    ],
    ['severity=critical namespace=staging alertname=KubePodCrashLooping', 'jeiger-ticket'],
    ['severity=warning namespace=staging-data alertname=KubeJobFailed', 'jeiger-ticket'],
    ['severity=page env=staging alertname=JeigerSentinelQuorumLost', 'jeiger-ticket'],
    ['severity=page env=prod alertname=JeigerSentinelQuorumLost', 'jeiger-page'],
    // TASK-108z F3 i: the dead-letter alert carries its environment now.
    [
      'severity=ticket k8s_namespace_name=prod alertname=JeigerQueueDeadLetterNotEmpty queue=indexer',
      'jeiger-ticket',
    ],
    [
      'severity=ticket k8s_namespace_name=staging alertname=JeigerQueueDeadLetterNotEmpty queue=indexer',
      'jeiger-ticket',
    ],
    // R7 (TASK-108z): the backlog and exporter alerts carry their environment.
    [
      'severity=page k8s_namespace_name=prod alertname=JeigerQueueBacklogAge queue=settlement',
      'jeiger-page',
    ],
    [
      'severity=page k8s_namespace_name=staging alertname=JeigerQueueBacklogAge queue=settlement',
      'jeiger-ticket',
    ],
    ['severity=page k8s_namespace_name=prod alertname=JeigerQueueExporterAbsent', 'jeiger-page'],
    [
      'severity=page k8s_namespace_name=staging alertname=JeigerQueueExporterAbsent',
      'jeiger-ticket',
    ],
    ['severity=info namespace=staging alertname=Anything', 'jeiger-null'],
    // TASK-235: the heartbeat goes off the host to the AWS relay's dead-man's switch.
    ['severity=none alertname=Watchdog', 'jeiger-watchdog'],
  ])(
    '%s -> %s',
    (labels, receiver) => {
      const work = mkdtempSync(join(tmpdir(), 'amtool-'));
      writeFileSync(join(work, 'am.yaml'), rendered);
      // check-config is not run here: the credential FILES it names do not
      // exist in this container, and routing does not read them.
      const r = docker(ALERTMANAGER, work, [
        'amtool',
        'config',
        'routes',
        'test',
        '--config.file=am.yaml',
        ...labels.split(' '),
      ]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout.trim().split('\n').at(-1), r.out).toBe(receiver);
    },
    200_000,
  );
});
