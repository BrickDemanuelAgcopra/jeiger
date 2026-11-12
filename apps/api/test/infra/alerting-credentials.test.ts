/**
 * TASK-108z · PDD §17 · the v0.6.0 gate: Alertmanager's credentials are sealed.
 *
 * 01-install.sh takes the ROUTING (addresses, relay, Telegram chat) from the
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
import { parse } from 'yaml';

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
  "ALERT_TELEGRAM_CHAT_ID='-5430869167'",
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
      'ALERT_VARS=(ALERT_EMAIL_TO ALERT_EMAIL_FROM ALERT_SMTP_SMARTHOST ALERT_SMTP_USERNAME ALERT_TELEGRAM_CHAT_ID)',
      pathLines(),
      ...[
        'load_alerting_env',
        'check_telegram_chat_id',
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
      'load_alerting_env; printf "%s" "$ALERT_EMAIL_TO $ALERT_TELEGRAM_CHAT_ID"',
      {
        ALERT_EMAIL_TO: 'me@example.org',
      },
    );
    expect(r.out).toBe('me@example.org -5430869167');
  });

  it.skipIf(!hasBash)('credentials in the environment are used before the SealedSecret', () => {
    const r = run(tree(ROUTING, true), 'load_alerting_env; credentials_source', {
      ALERT_SMTP_PASSWORD: 'x',
      ALERT_TELEGRAM_BOT_TOKEN: '1:not-a-real-token',
    });
    expect(r.out).toBe('env');
  });

  it.skipIf(!hasBash)('refuses a routing file that carries a credential', () => {
    const r = run(tree([...ROUTING, "ALERT_SMTP_PASSWORD='hunter2'"], true), 'load_alerting_env');
    expect(r.status).toBe(1);
    expect(r.out).toContain('a credential is sealed, never committed');
    expect(r.out).not.toContain('hunter2');
  });

  it.skipIf(!hasBash)('refuses a routing file that carries the bot token', () => {
    const r = run(
      tree([...ROUTING, "ALERT_TELEGRAM_BOT_TOKEN='1:not-a-real-token'"], true),
      'load_alerting_env',
    );
    expect(r.status).toBe(1);
    expect(r.out).toContain('a credential is sealed, never committed');
    expect(r.out).not.toContain('not-a-real-token');
  });

  it.skipIf(!hasBash)('accepts a group chat ID, which is negative', () => {
    const r = run(tree(ROUTING, true), 'load_alerting_env; check_telegram_chat_id && echo ok');
    expect(r.status).toBe(0);
    expect(r.out.trim()).toBe('ok');
  });

  it.skipIf(!hasBash)(
    'refuses a chat ID that is not an integer, before it reaches the unquoted template',
    () => {
      for (const id of ['#jeiger-alerts', '-1 }', '12a', '-']) {
        const r = run(tree(ROUTING, true), 'check_telegram_chat_id', {
          ALERT_TELEGRAM_CHAT_ID: id,
        });
        expect(r.status, id).toBe(1);
        expect(r.out, id).toContain('ALERT_TELEGRAM_CHAT_ID must be an integer');
      }
    },
  );

  it('the chat ID is checked before the routing is rendered', () => {
    const body = fn('ensure_alertmanager_config');
    expect(body.indexOf('check_telegram_chat_id')).toBeGreaterThan(0);
    expect(body.indexOf('check_telegram_chat_id')).toBeLessThan(body.indexOf('render '));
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

interface TelegramConfig {
  chat_id: number;
  parse_mode?: string;
  disable_notifications?: boolean;
  bot_token?: string;
  message?: string;
}
interface Receiver {
  name: string;
  email_configs?: { headers?: Record<string, string> }[];
  telegram_configs?: TelegramConfig[];
  slack_configs?: unknown[];
}

describe('config/alertmanager.yaml.tmpl: page → email + Telegram, ticket → Telegram, silently (PDD §17, q1223)', () => {
  const template = readFileSync(
    resolve(repo, 'infra/observability/config/alertmanager.yaml.tmpl'),
    'utf8',
  );
  // What render() does, with the values a real install would substitute.
  const values: Record<string, string> = {
    ALERT_EMAIL_TO: 'oncall@example.com',
    ALERT_EMAIL_FROM: 'alerts@example.com',
    ALERT_SMTP_SMARTHOST: 'smtp.gmail.com:587',
    ALERT_SMTP_USERNAME: 'alerts@example.com',
    ALERT_TELEGRAM_CHAT_ID: '-5430869167',
  };
  const rendered = template.replaceAll(/\$\{([A-Z_]+)\}/g, (_, name: string) => {
    const value = values[name];
    expect(value, name).toBeDefined();
    return value ?? '';
  });
  const config = parse(rendered) as {
    global: Record<string, unknown>;
    receivers: Receiver[];
  };
  const receiver = (name: string): Receiver => {
    const found = config.receivers.find((r) => r.name === name);
    expect(found, name).toBeDefined();
    return found as Receiver;
  };

  it('names exactly the ALERT_* variables 01-install.sh renders it with', () => {
    const names = new Set([...template.matchAll(/\$\{([A-Z_]+)\}/g)].map((m) => m[1]));
    const declared = /ALERT_VARS=\(([^)]*)\)/.exec(install)?.[1]?.split(/\s+/).filter(Boolean);
    expect([...names].toSorted()).toEqual((declared ?? []).toSorted());
  });

  it('page goes to email and Telegram; ticket to Telegram only, with no sound', () => {
    const page = receiver('jeiger-page');
    expect(page.email_configs).toHaveLength(1);
    expect(page.telegram_configs).toHaveLength(1);
    expect(page.telegram_configs?.[0]?.disable_notifications).not.toBe(true);

    const ticket = receiver('jeiger-ticket');
    expect(ticket.email_configs).toBeUndefined();
    expect(ticket.telegram_configs).toHaveLength(1);
    expect(ticket.telegram_configs?.[0]?.disable_notifications).toBe(true);

    expect(config.receivers.some((r) => r.slack_configs)).toBe(false);
  });

  // HTML, said explicitly: the Prometheus Operator drops an empty
  // `parse_mode` (`omitempty`), so '' ran as Alertmanager's default HTML
  // anyway, which is how the first live install got the "exceeds Telegram
  // limits" replacement. HTML escapes `<` and `&` (html/template).
  it('the chat ID renders as an integer, and the parse mode is the one that actually runs (HTML)', () => {
    for (const name of ['jeiger-page', 'jeiger-ticket']) {
      for (const tg of receiver(name).telegram_configs ?? []) {
        expect(tg.chat_id, name).toBe(-5430869167);
        expect(tg.parse_mode, name).toBe('HTML');
      }
    }
  });

  it('the bot token is read from the mounted Secret, never inlined', () => {
    expect(config.global['telegram_bot_token_file']).toBe(
      '/etc/alertmanager/secrets/alertmanager-credentials/telegram-bot-token',
    );
    expect(config.global['telegram_bot_token']).toBeUndefined();
    for (const r of config.receivers) {
      for (const tg of r.telegram_configs ?? []) expect(tg.bot_token, r.name).toBeUndefined();
    }
  });

  // Telegram refuses more than 4096 characters, and Alertmanager then sends
  // "message length exceeds Telegram limits" instead of the alert: a dozen
  // KubeJobFailed jobs did that on the first live install (TASK-108z).
  it('a Telegram message lists at most eight alerts and says how many there were', () => {
    const message = receiver('jeiger-page').telegram_configs?.[0]?.message ?? '';
    expect(message).toContain('{{ range $i, $a := .Alerts }}{{ if lt $i 8 }}');
    expect(message).toContain('{{ if gt (len .Alerts) 8 }}');
    expect(message).toContain('the first 8 of {{ len .Alerts }}');
    // The description and runbook once per group, never once per alert.
    expect(message.match(/Annotations\.description/g)).toHaveLength(1);
    expect(message).toContain('{{ (index .Alerts 0).Annotations.description }}');
  });

  it('a ticket sends the same message shape as a page (one anchor, no second copy)', () => {
    const page = receiver('jeiger-page').telegram_configs?.[0]?.message;
    expect(page).toBeTruthy();
    expect(receiver('jeiger-ticket').telegram_configs?.[0]?.message).toBe(page);
    expect(template).toContain('message: &telegram_message');
    expect(template).toContain('message: *telegram_message');
  });

  it('no title prints a label the group may not share', () => {
    const subject = receiver('jeiger-page').email_configs?.[0]?.headers?.['Subject'] ?? '';
    const telegram = receiver('jeiger-page').telegram_configs?.[0]?.message ?? '';
    for (const title of [subject, telegram.split('\n')[0] ?? '']) {
      expect(title).toContain('.GroupLabels.alertname');
      expect(title).toContain('{{ with .CommonLabels.namespace }}');
      expect(title).not.toContain('.CommonLabels.cluster');
    }
  });

  // TASK-235 (ADR-178 §4): Watchdog leaves the host as a heartbeat to the AWS
  // relay, read from a mounted file, and 01-install.sh falls back to jeiger-null
  // on exactly the marked line when the credential is absent.
  it('Watchdog heartbeats to the relay from a mounted URL file, with a marked fallback', () => {
    const watchdog = receiver('jeiger-watchdog') as Receiver & {
      webhook_configs?: { url?: string; url_file?: string; send_resolved?: boolean }[];
    };
    expect(watchdog.webhook_configs).toHaveLength(1);
    expect(watchdog.webhook_configs?.[0]?.url_file).toBe(
      '/etc/alertmanager/secrets/alertmanager-credentials/watchdog-url',
    );
    expect(watchdog.webhook_configs?.[0]?.url).toBeUndefined();

    const routes = (
      config as unknown as { route: { routes: { receiver: string; matchers?: string[] }[] } }
    ).route.routes;
    const route = routes.find((r) => r.matchers?.includes('alertname = Watchdog'));
    expect(route?.receiver).toBe('jeiger-watchdog');
    expect(template).toContain('- receiver: jeiger-watchdog # WATCHDOG_ROUTE');
    expect(install).toContain(
      's/receiver: jeiger-watchdog # WATCHDOG_ROUTE/receiver: jeiger-null # WATCHDOG_ROUTE: no watchdog-url/',
    );
    expect(install).toContain("-o 'jsonpath={.data.watchdog-url}'");
  });
});
