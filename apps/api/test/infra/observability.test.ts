/**
 * The dashboards and the alert rules, checked against the code that feeds them
 * (P40 · TASK-040 · PDD §17).
 *
 * ## Why this test exists
 *
 * A Grafana panel names a metric as *text*. Nothing fails when the instrument
 * behind it is renamed, or was never added: the panel draws an empty graph. An
 * empty graph during an incident reads as "the system is quiet", which is the
 * worst possible way for a dashboard to be wrong — it is confidently
 * reassuring. A Prometheus alert on a metric that does not exist is worse
 * still: it can never fire, and nothing anywhere says so.
 *
 * Neither failure is visible in staging, because both look exactly like a
 * healthy platform. So they are caught here, where a `pnpm test` fails.
 *
 * The same argument the repository already makes twice over:
 * `test/infra/helm-chart.test.ts` compares the chart's declared environment
 * variables against `ENV_SCHEMAS` so "a variable added to a deployable's schema
 * and forgotten here fails a unit test rather than a pod", and
 * `test/infra/dockerfiles.test.ts` asserts the eight PDD §16 deployables exist.
 * This is that, for observability.
 *
 * ## What it does NOT check
 *
 * That a query returns data. That needs a running Prometheus with real traffic,
 * which is `infra/observability/02-verify.sh` — and it is an acceptance
 * criterion of this task rather than a unit test.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { GAME_SERVER_METRICS } from '@jeiger/contracts';

import {
  allPrometheusNames,
  HTTP_SERVER_DURATION_METRIC,
  METRICS,
  prometheusName,
} from '../../src/telemetry/metrics.constants.js';

const OBS_DIR = join(import.meta.dirname, '../../../../infra/observability');
const DASHBOARD_DIR = join(OBS_DIR, 'dashboards');
const ALERT_DIR = join(OBS_DIR, 'alerts');
const LOKI_RULE_DIR = join(OBS_DIR, 'loki-rules');

/**
 * Where every `runbook_url` points: this repository's own ALERTS.md (prod
 * operator R11, TASK-108z). The rules said `github.com/jeiger/jeiger`, a
 * repository that does not exist (404, checked 2026-10-17), so the runbook line
 * of every notification led nowhere. Pinned here, and swept below for any other
 * spelling anywhere under infra/observability.
 */
const RUNBOOK_BASE =
  'https://github.com/BrickDemanuelAgcopra/jeiger/blob/main/infra/observability/docs/ALERTS.md#';
const RUNBOOK_URL = new RegExp(
  `^${RUNBOOK_BASE.replaceAll(/[.*+?^${}()|[\]\\/]/gu, '\\$&')}[a-z]+$`,
  'u',
);

/**
 * PDD §17's table, one dashboard per row, plus the Notification dashboard the
 * P40 prompt asks for separately. The file names are asserted rather than
 * discovered: a dashboard deleted in a refactor is exactly the kind of loss
 * nobody notices, and "the directory has seven files" would not catch a rename.
 */
const REQUIRED_DASHBOARDS = [
  'jeiger-api.json',
  'jeiger-queues.json',
  'jeiger-game.json',
  'jeiger-event-funnel.json',
  // P75: feature map §34 "Dating funnels" (PRD ANA-1's dating slice).
  'jeiger-dating-funnel.json',
  /*
   * P87d: feature map §2 row 22's "referral analytics" (`PROF-6`). Its own
   * dashboard rather than a row on the dating one, which is §34's and is about
   * a different thing — and PDD §17's table gained the row to match, because a
   * dashboard this list requires and that document does not name is a dashboard
   * nobody agreed to keep.
   */
  'jeiger-profile.json',
  'jeiger-commerce.json',
  'jeiger-data-stores.json',
  'jeiger-notifications.json',
] as const;

/**
 * The alerts PDD §17 names, plus the two the P40 prompt adds ("webhook
 * failures", "disk"). Every one of these is a rule somebody decided was worth
 * waking a human for; a refactor that drops one is a capability lost silently.
 */
const REQUIRED_ALERTS = [
  // "SLO burn-rate alerts (99.9% API)" — the multi-window pair plus its
  // ticket-level siblings.
  'JeigerApiErrorBudgetBurnFast',
  'JeigerApiErrorBudgetBurnMedium',
  'JeigerApiErrorBudgetBurnSlow',
  'JeigerApiErrorBudgetBurnVerySlow',
  // "queue age > 5 min"
  'JeigerQueueBacklogAge',
  // "game timer job failures"
  'JeigerGameTimerJobsFailing',
  // "webhook failures"
  'JeigerWebhookHandlerFailing',
  // "replication lag"
  'JeigerPostgresReplicationLag',
  // "disk"
  'JeigerVolumeAlmostFull',
  /*
   * TASK-108z: the prod operator's rule list for the node-wide stalls — etcd slow
   * requests and leader changes per node, node steal, iowait and PSI. Sentinel's
   * TILT and `+sdown` are LogQL and held below, in REQUIRED_LOKI_ALERTS.
   */
  'JeigerEtcdSlowApplies',
  'JeigerEtcdLeaderChanges',
  'JeigerEtcdNoLeader',
  'JeigerNodeCpuSteal',
  'JeigerNodeIowait',
  'JeigerNodeIoPressure',
  'JeigerNodeCpuPressure',
] as const;

/** TASK-108z: Sentinel's TILT and `+sdown`, which exist only as log lines. */
const REQUIRED_LOKI_ALERTS = [
  'JeigerSentinelTilt',
  'JeigerSentinelQuorumLost',
  'JeigerSentinelSdownFlapping',
] as const;

/** The four datasource uids Grafana is provisioned with. */
const DATASOURCE_UIDS = new Set(['prometheus', 'tempo', 'loki', 'alertmanager']);

/* ------------------------------------------------------------------------- */

interface Panel {
  readonly type?: string;
  readonly title?: string;
  readonly description?: string;
  readonly datasource?: { readonly type?: string; readonly uid?: string };
  readonly targets?: readonly { readonly expr?: string }[];
  readonly panels?: readonly Panel[];
}

interface Dashboard {
  readonly uid?: string;
  readonly title?: string;
  readonly id?: unknown;
  readonly panels?: readonly Panel[];
  readonly templating?: { readonly list?: readonly { readonly query?: unknown }[] };
}

function readDashboard(file: string): Dashboard {
  return JSON.parse(readFileSync(join(DASHBOARD_DIR, file), 'utf8')) as Dashboard;
}

/** Rows nest their children, so panels are collected depth-first. */
function flattenPanels(panels: readonly Panel[] | undefined): Panel[] {
  const flat: Panel[] = [];
  for (const panel of panels ?? []) {
    flat.push(panel, ...flattenPanels(panel.panels));
  }
  return flat;
}

const dashboardFiles = readdirSync(DASHBOARD_DIR).filter((f) => f.endsWith('.json'));
const dashboards = dashboardFiles.map((file) => [file, readDashboard(file)] as const);

interface AlertRule {
  readonly alert?: string;
  readonly record?: string;
  readonly expr?: string;
  readonly for?: string;
  readonly labels?: Record<string, string>;
  readonly annotations?: Record<string, string>;
}

interface RuleFile {
  readonly kind?: string;
  readonly metadata?: { readonly labels?: Record<string, string> };
  readonly spec?: {
    readonly groups?: readonly { readonly name?: string; readonly rules?: readonly AlertRule[] }[];
  };
}

const alertFiles = readdirSync(ALERT_DIR).filter((f) => f.endsWith('.yaml'));
const ruleFiles = alertFiles.map((file) => {
  // The files are templates in one respect only: `${OBS_NAMESPACE}` in the
  // namespace. Substituted here with a placeholder so `yaml` can parse them,
  // rather than skipping the files the installer actually applies.
  const raw = readFileSync(join(ALERT_DIR, file), 'utf8').replaceAll(
    '${OBS_NAMESPACE}',
    'observability',
  );
  return [file, parse(raw) as RuleFile] as const;
});

const allRules = ruleFiles.flatMap(([file, doc]) =>
  (doc.spec?.groups ?? []).flatMap((group) =>
    (group.rules ?? []).map((rule) => ({ file, group: group.name ?? '', rule })),
  ),
);
const alertRules = allRules.filter((r) => r.rule.alert !== undefined);

interface LokiRuleConfigMap {
  readonly kind?: string;
  readonly metadata?: { readonly labels?: Record<string, string> };
  readonly data?: Record<string, string>;
}

/**
 * `loki-rules/*.rules.yaml`: ConfigMaps whose data are Loki ruler files (LogQL).
 * Not PrometheusRules, which is why they live outside `alerts/`; held to the same
 * notification contract below, because they reach the same Alertmanager.
 */
const lokiRuleFiles = readdirSync(LOKI_RULE_DIR)
  .filter((f) => f.endsWith('.rules.yaml'))
  .map((file) => {
    const raw = readFileSync(join(LOKI_RULE_DIR, file), 'utf8').replaceAll(
      '${OBS_NAMESPACE}',
      'observability',
    );
    return [file, parse(raw) as LokiRuleConfigMap] as const;
  });
const lokiAlertRules = lokiRuleFiles.flatMap(([file, doc]) =>
  Object.values(doc.data ?? {}).flatMap((body) =>
    ((parse(body) as { groups?: { rules?: AlertRule[] }[] }).groups ?? []).flatMap((group) =>
      (group.rules ?? []).map((rule) => ({ file, rule })),
    ),
  ),
);
const recordedNames = new Set(allRules.flatMap((r) => (r.rule.record ? [r.rule.record] : [])));

/**
 * Every metric name a panel or a rule is allowed to reference.
 *
 * Three sources, and the split matters:
 *  · {@link allPrometheusNames} — what `apps/api` emits, computed from the
 *    registry through the same `prometheusName()` the dashboards were written
 *    against, so the OTel-to-Prometheus translation cannot drift.
 *  · the recording rules' own outputs, which are metrics too.
 *  · `EXTERNAL_METRICS` — everything published by something other than JEIGER.
 */
const EXTERNAL_METRICS = [
  /*
   * The OTel HTTP instrumentation's histogram, which the SLO is built on (see
   * the note on HTTP_SERVER_DURATION_METRIC for why, and not on ours).
   *
   * `_seconds` IS PART OF THE NAME. The instrument's unit is `s` and the
   * collector's exporter appends the spelled-out unit before the histogram
   * suffix — the same rule `prometheusName()` implements for JEIGER's own
   * metrics. Writing these three by hand without it is exactly the mistake this
   * test exists to catch, and it caught it here first.
   */
  ...(['bucket', 'count', 'sum'] as const).map(
    (suffix) => `${HTTP_SERVER_DURATION_METRIC.replaceAll('.', '_')}_seconds_${suffix}`,
  ),
  /*
   * node-exporter, in the `observability-node` namespace (ADR-047 §4).
   *
   * These two replaced `kubelet_volume_stats_*`, which P40 first built PDD §17's
   * disk alert on and which DOES NOT EXIST on this cluster: `local-path`
   * provisions `hostPath` volumes and the kubelet's hostPath plugin implements no
   * metrics provider, so no volume carries a `pvcRef` and no PVC statistics are
   * emitted. `02-verify.sh --disk` is what found that.
   */
  'node_filesystem_avail_bytes',
  'node_filesystem_size_bytes',
  /*
   * TASK-108z's node-stall rules. Names checked against node_exporter's
   * collector source (`cpu_linux.go`, `pressure_linux.go`, `uname.go`).
   */
  'node_cpu_seconds_total',
  'node_uname_info',
  'node_pressure_io_stalled_seconds_total',
  'node_pressure_cpu_waiting_seconds_total',
  /*
   * Embedded etcd v3.6.14 (k3s v1.36.4), scraped by kubeEtcd in the prod sizing.
   * Read off a live k3s v1.36.4 member's :2381/metrics at TASK-108z, and
   * `etcd_server_slow_apply_total` is the counter etcd increments where it logs
   * "apply request took too long" (server/etcdserver/txn/util.go).
   */
  'etcd_server_slow_apply_total',
  'etcd_server_leader_changes_seen_total',
  'etcd_server_has_leader',
  // CloudNativePG's instance exporter.
  'cnpg_pg_replication_lag',
  'cnpg_backends_total',
  // The three store exporters, all verified against a live store — see
  // infra/observability/evidence/acceptance.txt.
  'redis_up',
  'redis_memory_used_bytes',
  'redis_memory_max_bytes',
  'redis_evicted_keys_total',
  'redis_instance_info',
  'elasticsearch_cluster_health_status',
  'elasticsearch_cluster_health_unassigned_shards',
  'elasticsearch_indices_search_query_time_seconds',
  'elasticsearch_indices_search_query_total',
  // JEIGER's own jmx_exporter rules — infra/k8s/data/base/cassandra.
  'cassandra_compaction_pending_tasks',
  'cassandra_client_request_latency_seconds',
  // Alloy's internal metrics.
  'loki_write_sent_entries_total',
] as const;

/**
 * What `apps/game` emits (P59), derived through the same translation.
 *
 * The declarations live in `@jeiger/contracts` because this test cannot import
 * another app's source; the Game dashboard (P60) plots both halves of PDD §17's
 * Game row, the room's and the API's.
 */
const gameServerPrometheusNames: readonly string[] = Object.values(GAME_SERVER_METRICS).flatMap(
  (metric) =>
    metric.kind === 'histogram'
      ? (['bucket', 'sum', 'count'] as const).map((suffix) => prometheusName(metric, suffix))
      : [prometheusName(metric)],
);

const knownMetrics = new Set<string>([
  ...allPrometheusNames(),
  ...gameServerPrometheusNames,
  ...recordedNames,
  ...EXTERNAL_METRICS,
]);

/**
 * Pull metric names out of a PromQL expression.
 *
 * Not a parser. It matches identifiers that are followed by `{`, `[`, a space
 * or the end, and then discards PromQL's own vocabulary — which is enough to
 * find `jeiger_*` and the handful of external families this codebase uses, and
 * is the property being tested. A full parser would be a dependency for no
 * extra confidence.
 */
const PROMQL_KEYWORDS = new Set([
  'sum',
  'rate',
  'irate',
  'increase',
  'avg',
  'min',
  'max',
  'count',
  'count_values',
  'histogram_quantile',
  'absent',
  'absent_over_time',
  'clamp_min',
  'clamp_max',
  'vector',
  'topk',
  'bottomk',
  'and',
  'or',
  'unless',
  'predict_linear',
  'delta',
  'idelta',
  'quantile',
  'stddev',
  'stdvar',
  'group',
  'label_replace',
  'label_join',
  'time',
  'offset',
  'bool',
  'scalar',
  'round',
  'abs',
  'ceil',
  'floor',
  'sum_over_time',
  'avg_over_time',
  'max_over_time',
  'min_over_time',
  'last_over_time',
  'deriv',
]);

/**
 * Pull metric names out of a PromQL expression.
 *
 * Not a parser — a parser would be a dependency for no extra confidence. It
 * removes the four places an identifier can appear WITHOUT being a metric name,
 * and then matches what is left:
 *
 *  1. **quoted strings.** `event_type=~"payment_intent.(succeeded|payment_failed)"`
 *     contains `payment_failed`, which is a value and not a metric.
 *  2. **`by (…)` / `without (…)` / `on (…)` lists.** Those are label names:
 *     `by (le, k8s_namespace_name)`.
 *  3. **label matchers.** Everything inside `{…}` is a label name or a value.
 *  4. **range and offset selectors.** `[$__rate_interval]`, `[30d]`.
 *
 * What survives is the metric names, each of which sits immediately before a
 * `{`, a `[` or an operator. The residual filter — must contain `_` or `:` —
 * discards the handful of bare words that get through.
 */
function metricsIn(expr: string): string[] {
  const stripped = expr
    // Quoted strings. No expression here contains an escaped quote, so the
    // simple form is correct and avoids a regex nobody can read.
    .replaceAll(/"[^"]*"/gu, '""')
    .replaceAll(/'[^']*'/gu, "''")
    .replaceAll(/\b(?:by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/giu, ' ')
    // The brace is kept as the anchor that says "a metric name preceded this".
    .replaceAll(/\{[^}]*\}/gu, '{}')
    .replaceAll(/\[[^\]]*\]/gu, '[]');

  const found = new Set<string>();
  for (const match of stripped.matchAll(/(?<![:\w."$])([a-z_][a-z\d_]*(?::[a-z\d_:]+)?)/giu)) {
    const name = match[1];
    if (name === undefined) continue;
    if (PROMQL_KEYWORDS.has(name.toLowerCase())) continue;
    // Recording-rule names carry a colon; anything else without an underscore is
    // a keyword or a stray word rather than a metric.
    if (!name.includes('_') && !name.includes(':')) continue;
    found.add(name);
  }
  return [...found];
}

/* ------------------------------------------------------------------------- */

describe('dashboards — PDD §17 coverage', () => {
  it.each(REQUIRED_DASHBOARDS)('%s exists', (file) => {
    expect(dashboardFiles).toContain(file);
  });

  it('ships no dashboard PDD §17 and the P40 prompt do not name', () => {
    // Not pedantry: an extra dashboard is an extra thing to keep true, and the
    // point of dashboards-as-code is that the set is a decision rather than an
    // accretion.
    expect(dashboardFiles.toSorted()).toEqual([...REQUIRED_DASHBOARDS].toSorted());
  });
});

describe('dashboards — structure', () => {
  it.each(dashboards)('%s has a stable uid and a title', (_file, dashboard) => {
    // Without a uid, every sync creates a duplicate instead of updating the
    // existing dashboard.
    expect(dashboard.uid).toMatch(/^jeiger-[a-z-]+$/u);
    expect(dashboard.title).toMatch(/^JEIGER \/ /u);
  });

  it.each(dashboards)('%s carries no exported id', (_file, dashboard) => {
    // A dashboard exported from a Grafana instance carries that instance's
    // numeric id, which means something different here.
    expect(dashboard.id).toBeNull();
  });

  it('declares every uid exactly once', () => {
    const uids = dashboards.map(([, d]) => d.uid);
    expect(new Set(uids).size).toBe(uids.length);
  });

  it.each(dashboards)('%s gives every panel a title', (_file, dashboard) => {
    const untitled = flattenPanels(dashboard.panels)
      .filter((panel) => (panel.title ?? '') === '')
      .map((panel) => panel.type ?? 'unknown');
    expect(untitled).toEqual([]);
  });

  it.each(dashboards)('%s gives every panel a description', (_file, dashboard) => {
    // A panel without a description is a graph whose meaning lives in whoever
    // wrote it. During an incident that person is asleep.
    const undescribed = flattenPanels(dashboard.panels)
      .filter((panel) => panel.type !== 'row')
      .filter((panel) => (panel.description ?? '').length < 20)
      .map((panel) => panel.title);
    expect(undescribed).toEqual([]);
  });

  it.each(dashboards)('%s names only provisioned datasources', (_file, dashboard) => {
    const unknown = flattenPanels(dashboard.panels)
      .filter((panel) => panel.type !== 'row' && panel.type !== 'text')
      .map((panel) => panel.datasource?.uid)
      .filter((uid) => uid === undefined || !DATASOURCE_UIDS.has(uid));
    // `undefined` included on purpose: a panel with no datasource inherits
    // Grafana's default, which is a silent dependency on install order.
    expect(unknown).toEqual([]);
  });

  it.each(dashboards)('%s gives every query panel a target', (_file, dashboard) => {
    const empty = flattenPanels(dashboard.panels)
      .filter((panel) => panel.type !== 'row' && panel.type !== 'text')
      .filter((panel) => (panel.targets ?? []).length === 0)
      .map((panel) => panel.title);
    expect(empty).toEqual([]);
  });
});

describe('dashboards — every metric a panel names is one something emits', () => {
  it.each(dashboards)('%s references no unknown metric', (_file, dashboard) => {
    const unknown = new Set<string>();
    for (const panel of flattenPanels(dashboard.panels)) {
      if (panel.datasource?.type !== 'prometheus') continue;
      for (const target of panel.targets ?? []) {
        for (const metric of metricsIn(target.expr ?? '')) {
          if (!knownMetrics.has(metric)) unknown.add(metric);
        }
      }
    }
    expect([...unknown].toSorted()).toEqual([]);
  });

  it('references every jeiger_* metric the application emits, somewhere', () => {
    // The converse sweep. An instrument nobody plots is either dead code or a
    // panel somebody forgot, and both are worth knowing about — the whole
    // reason to emit a metric is that a human will look at it.
    const referenced = new Set<string>();
    for (const [, dashboard] of dashboards) {
      for (const panel of flattenPanels(dashboard.panels)) {
        for (const target of panel.targets ?? []) {
          for (const metric of metricsIn(target.expr ?? '')) referenced.add(metric);
        }
      }
    }
    for (const { rule } of allRules) {
      for (const metric of metricsIn(rule.expr ?? '')) referenced.add(metric);
    }

    const orphans = [...allPrometheusNames(), ...gameServerPrometheusNames].filter(
      (name) =>
        !referenced.has(name) &&
        // A histogram is plotted through its `_bucket`; `_sum` and `_count`
        // existing unreferenced is normal.
        !name.endsWith('_sum') &&
        !name.endsWith('_count'),
    );
    expect(orphans).toEqual([]);
  });
});

describe('alert rules', () => {
  it.each(ruleFiles)('%s is a PrometheusRule with the selector label', (_file, doc) => {
    expect(doc.kind).toBe('PrometheusRule');
    // Without it the object is applied, accepted and never evaluated — the
    // failure mode with no error message anywhere. See
    // `ruleSelectorNilUsesHelmValues: false` in the chart values.
    expect(doc.metadata?.labels?.['jeiger.com/observability']).toBe('true');
  });

  it.each(REQUIRED_ALERTS)('%s is defined', (name) => {
    expect(alertRules.map((r) => r.rule.alert)).toContain(name);
  });

  it('02-verify.sh proves exactly these loaded on the cluster', () => {
    // Its "rule loaded" loop said it was this list and had drifted to 5 of the 7
    // TASK-108z rules, missing the one that pages (prod operator, #65 review).
    const verify = readFileSync(join(OBS_DIR, '02-verify.sh'), 'utf8');
    const section = verify.indexOf("log '4. the alert rules'");
    const from = verify.indexOf('for alert in', section);
    const to = verify.indexOf('; do', from);
    expect(section).toBeGreaterThan(-1);
    expect(verify.slice(to, verify.indexOf('done', to))).toContain('pass "rule loaded: ${alert}"');
    const listed = verify.slice(from, to).match(/Jeiger[A-Za-z]+/g) ?? [];
    expect(listed.toSorted()).toEqual([...REQUIRED_ALERTS].toSorted());
  });

  it('names every alert exactly once', () => {
    const names = alertRules.map((r) => r.rule.alert);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(alertRules.map((r) => [r.rule.alert ?? '', r.rule] as const))(
    '%s has a severity Alertmanager routes',
    (_name, rule) => {
      // `config/alertmanager.yaml.tmpl` routes on exactly these. A rule with any
      // other severity reaches the catch-all, which pages.
      expect(['page', 'ticket']).toContain(rule.labels?.['severity']);
    },
  );

  it.each(alertRules.map((r) => [r.rule.alert ?? '', r.rule] as const))(
    '%s has a `for` window',
    (_name, rule) => {
      // An alert with no `for` fires on a single evaluation, which for every
      // rule here means firing on one bad scrape during a rolling restart.
      expect(rule.for).toMatch(/^\d+[smh]$/u);
    },
  );

  it.each(alertRules.map((r) => [r.rule.alert ?? '', r.rule] as const))(
    '%s has a summary, a description and a runbook',
    (_name, rule) => {
      expect(rule.annotations?.['summary'] ?? '').not.toBe('');
      expect((rule.annotations?.['description'] ?? '').length).toBeGreaterThan(40);
      // The runbook URL is put in the notification itself
      // (`config/alertmanager.yaml.tmpl`), so an empty one is a page with
      // nowhere to go.
      expect(rule.annotations?.['runbook_url'] ?? '').toMatch(RUNBOOK_URL);
    },
  );

  /*
   * AND THE SECTION IT POINTS AT EXISTS.
   *
   * The assertion above checks the URL's shape, which is the easy half. A
   * well-formed link to a heading nobody wrote is a page at 3am that ends in a
   * GitHub anchor that silently does nothing — strictly worse than no link, because
   * the responder spends the first minute wondering whether they misread it.
   *
   * The anchor is GitHub's slug of the `### Heading`: lower-cased, spaces to
   * hyphens, punctuation dropped. Every `runbook_url` in this repository ends in a
   * bare `[a-z]+`, so comparing against the squashed heading text is exact.
   */
  it('every runbook_url under infra/observability, docs included, uses the pinned base', () => {
    const files = readdirSync(OBS_DIR, { recursive: true, encoding: 'utf8' }).filter((f) =>
      /\.(ya?ml|md|tmpl)$/u.test(f),
    );
    const urls = files.flatMap((f) =>
      [...readFileSync(join(OBS_DIR, f), 'utf8').matchAll(/runbook_url: *(\S+)/gu)].map(
        (m) => `${f}: ${m[1] ?? ''}`,
      ),
    );
    expect(urls.length).toBeGreaterThanOrEqual(37);
    expect(urls.filter((u) => !u.split(': ')[1]?.startsWith(RUNBOOK_BASE))).toEqual([]);
  });

  it('every runbook_url points at a section that exists in ALERTS.md', () => {
    const runbook = readFileSync(join(OBS_DIR, 'docs/ALERTS.md'), 'utf8');
    const anchors = new Set<string>();
    for (const match of runbook.matchAll(/^#{2,3} (.+)$/gmu)) {
      const heading = match[1] ?? '';
      // A heading may name two alerts — "### JeigerA · JeigerB" — and GitHub slugs
      // the whole line, but each alert also has to be findable on its own, so both
      // the whole slug and each word in it are accepted.
      anchors.add(heading.toLowerCase().replaceAll(/[^a-z0-9]/gu, ''));
      for (const word of heading.split(/[^A-Za-z0-9]+/u)) anchors.add(word.toLowerCase());
    }

    const missing = alertRules
      .map((r) => ({
        alert: r.rule.alert ?? '',
        anchor: (r.rule.annotations?.['runbook_url'] ?? '').split('#')[1] ?? '',
      }))
      .filter(({ anchor }) => !anchors.has(anchor))
      .map(({ alert, anchor }) => `${alert} -> #${anchor}`);

    expect(missing).toEqual([]);
  });

  it.each(alertRules.map((r) => [r.rule.alert ?? '', r.rule] as const))(
    '%s references no unknown metric',
    (_name, rule) => {
      const unknown = metricsIn(rule.expr ?? '').filter((m) => !knownMetrics.has(m));
      expect(unknown).toEqual([]);
    },
  );

  it('builds the SLO on the HTTP-layer histogram, not on the interceptor counter', () => {
    // The one substantive claim in `alerts/api-slo.rules.yaml`, asserted rather
    // than left to a comment: JEIGER's own counter is recorded by a Nest
    // interceptor, which runs after the guards, so a 401, a 429, a 403 and the
    // terminal 404 never reach it. Using it as the SLO's denominator would
    // divide by the wrong number.
    const sli = allRules.filter((r) => r.rule.record?.startsWith('jeiger:api_error_ratio'));
    expect(sli.length).toBeGreaterThan(0);
    for (const { rule } of sli) {
      expect(rule.expr).toContain('http_server_request_duration_seconds_count');
      expect(rule.expr).not.toContain(prometheusName(METRICS.httpRequests));
    }
  });

  it('answers zero, not nothing, when a window holds no 5xx', () => {
    // With no 5xx the errors sum is an EMPTY vector, and an empty vector
    // divided by anything is no series: the burn-rate and availability panels
    // read "No data" exactly when the API was perfect (TASK-096, on staging).
    // The rules fall back to `total * 0`, which keeps the namespace label.
    const sli = allRules.filter((r) => r.rule.record?.startsWith('jeiger:api_error_ratio:'));
    expect(sli.length).toBeGreaterThan(0);
    for (const { rule } of sli) {
      expect(rule.expr, rule.record).toMatch(/\bor\b[\s\S]*\* 0\s*\)/u);
    }
    // …and every dashboard expression dividing a 5xx sum falls back to zero.
    for (const [file, dashboard] of dashboards) {
      for (const panel of dashboard.panels ?? []) {
        for (const target of panel.targets ?? []) {
          const expr = target.expr ?? '';
          if (!expr.includes('http_response_status_code=~"5.."') || !expr.includes('/')) continue;
          expect(expr, `${file} › ${panel.title ?? ''}`).toContain('or vector(0)');
        }
      }
    }
  });

  it('derives every burn-rate threshold from the 99.9% objective', () => {
    // PRD §8's number appears as `0.001` in each threshold, multiplied by the
    // burn rate. A hard-coded `0.0144` would be the same number today and
    // would silently stop tracking the objective if it ever changed.
    const burnRules = alertRules.filter((r) =>
      r.rule.alert?.startsWith('JeigerApiErrorBudgetBurn'),
    );
    expect(burnRules).toHaveLength(4);
    for (const { rule } of burnRules) {
      expect(rule.expr).toContain('* 0.001');
    }
  });

  it('pairs a long window with a short one in every burn-rate alert', () => {
    // Without the short window a five-minute outage keeps the alert firing for
    // an hour after recovery, and the next page is trusted less.
    for (const { rule } of alertRules.filter((r) =>
      r.rule.alert?.startsWith('JeigerApiErrorBudgetBurn'),
    )) {
      const windows = [...(rule.expr ?? '').matchAll(/jeiger:api_error_ratio:rate(\w+)/gu)].map(
        (m) => m[1],
      );
      expect(new Set(windows).size).toBe(2);
    }
  });

  it('guards every metric family whose name could not be verified upstream', () => {
    // `cnpg_*` and `cassandra_*` are the two families no live exporter was
    // available to confirm — one because a developer machine has no
    // CloudNativePG, the other because JEIGER defines the names itself. Each
    // gets an `absent()` alert, so a name that turns out wrong is loud rather
    // than a panel drawing nothing for ever.
    const absentGuards = alertRules
      .filter((r) => (r.rule.expr ?? '').includes('absent('))
      .map((r) => r.rule.expr ?? '')
      .join('\n');
    expect(absentGuards).toContain('cnpg_pg_replication_lag');
    expect(absentGuards).toContain('cassandra_compaction_pending_tasks');
  });
});

describe('Loki alert rules (loki-rules/, TASK-108z)', () => {
  it.each(lokiRuleFiles)('%s is a ConfigMap the rules sidecar picks up', (_file, doc) => {
    // The Loki chart's sidecar watches ConfigMaps carrying `loki_rule`
    // (values/loki.values.yaml). Without the label the file is applied, accepted
    // and never loaded — the same silent failure as a PrometheusRule without its
    // selector label.
    expect(doc.kind).toBe('ConfigMap');
    expect(doc.metadata?.labels?.['loki_rule']).toBeDefined();
  });

  it.each(REQUIRED_LOKI_ALERTS)('%s is defined', (name) => {
    expect(lokiAlertRules.map((r) => r.rule.alert)).toContain(name);
  });

  it('sends the same `cluster` label Prometheus puts on every PrometheusRule alert', () => {
    // R11: the ruler's alerts carried no `cluster`, so they grouped and read
    // unlike every other alert. Loki 3.7.7 adds `ruler.external_labels` to each
    // alert it sends (checked against the image with a capture server).
    const values = (file: string): Record<string, unknown> =>
      parse(readFileSync(join(OBS_DIR, 'values', file), 'utf8')) as Record<string, unknown>;
    const loki = values('loki.values.yaml') as {
      loki?: { rulerConfig?: { external_labels?: Record<string, string> } };
    };
    const kps = values('kube-prometheus-stack.values.yaml') as {
      prometheus?: { prometheusSpec?: { externalLabels?: Record<string, string> } };
    };
    const cluster = kps.prometheus?.prometheusSpec?.externalLabels?.['cluster'];
    expect(cluster).toBeTruthy();
    expect(loki.loki?.rulerConfig?.external_labels).toEqual({ cluster });
  });

  it('shares no alert name with a PrometheusRule', () => {
    // One Alertmanager receives both sets, and it groups and silences by name.
    const names = [...alertRules, ...lokiAlertRules].map((r) => r.rule.alert);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(lokiAlertRules.map((r) => [r.rule.alert ?? '', r.rule] as const))(
    '%s has a routed severity, a `for` window and a runbook section that exists',
    (_name, rule) => {
      expect(['page', 'ticket']).toContain(rule.labels?.['severity']);
      expect(rule.for).toMatch(/^\d+[smh]$/u);
      expect(rule.annotations?.['summary'] ?? '').not.toBe('');
      expect((rule.annotations?.['description'] ?? '').length).toBeGreaterThan(40);
      const url = rule.annotations?.['runbook_url'] ?? '';
      expect(url).toMatch(RUNBOOK_URL);
      const runbook = readFileSync(join(OBS_DIR, 'docs/ALERTS.md'), 'utf8');
      const anchor = url.split('#')[1] ?? '';
      const headings = [...runbook.matchAll(/^#{2,3} (.+)$/gmu)].map((m) =>
        (m[1] ?? '').toLowerCase().replaceAll(/[^a-z0-9]/gu, ''),
      );
      expect(headings).toContain(anchor);
    },
  );

  it('reads only the Sentinel containers of the data namespaces', () => {
    // Alloy labels streams with `namespace` and `container` (config/alloy.alloy);
    // a selector naming a label Alloy does not set matches nothing, silently.
    for (const { rule } of lokiAlertRules) {
      expect(rule.expr).toContain('namespace=~"prod-data|staging-data"');
      expect(rule.expr).toContain('container="sentinel"');
    }
  });
});

describe("the chart's own alert text (R11, TASK-108z)", () => {
  it('KubeHpaMaxedOut says which HPA, without the external label it cannot render', () => {
    // Upstream ends "on cluster {{ $labels.cluster }}.", and `cluster` is added by
    // Prometheus after the annotations render, so it read "on cluster .". Chart
    // 90.2.0 uses this map's description in place of its own.
    const kps = parse(
      readFileSync(join(OBS_DIR, 'values/kube-prometheus-stack.values.yaml'), 'utf8'),
    ) as {
      defaultRules?: { additionalRuleAnnotations?: Record<string, { description?: string }> };
    };
    const description =
      kps.defaultRules?.additionalRuleAnnotations?.['KubeHpaMaxedOut']?.description ?? '';
    expect(description).toContain('{{ $labels.namespace }}/{{ $labels.horizontalpodautoscaler }}');
    expect(description).not.toContain('cluster');
  });
});

/*
 * THE LABEL THE WHOLE API SLO IS FILTERED ON, AND WHERE ITS VALUE COMES FROM.
 *
 * Every SLO rule, the four burn-rate alerts, `JeigerApiNoTelemetry` and six panels
 * on the API dashboard select `service_name="…"`. That label is not the deployable's
 * name: it is `OTEL_SERVICE_NAME`, which `infra/helm/jeiger/templates/_helpers.tpl`
 * has set to `jeiger-<name>` since P38.
 *
 * P40 first wrote `service_name="api-core"` in all twenty-two places, from memory
 * rather than from the chart. Nothing failed. The rules loaded, the dashboards
 * rendered, `02-verify.sh` passed 59 checks — and the entire SLO selected zero
 * series, which is indistinguishable from a healthy API that nobody is calling.
 * It was found by deploying api-core and reading its ConfigMap.
 *
 * So the agreement is asserted against the chart's own helper, not against a
 * constant repeated here. Renaming the scheme in `_helpers.tpl` fails this test.
 */
describe('the API SLO selects the service name the chart actually sets', () => {
  const HELPERS = readFileSync(
    join(import.meta.dirname, '../../../../infra/helm/jeiger/templates/_helpers.tpl'),
    'utf8',
  );

  /** The literal `OTEL_SERVICE_NAME` line in the chart, e.g. `printf "jeiger-%s" .name`. */
  const serviceNameLine = HELPERS.split('\n').find((l) => l.includes('OTEL_SERVICE_NAME:'));

  it('the chart still derives OTEL_SERVICE_NAME from a prefix and the deployable name', () => {
    expect(serviceNameLine).toBeDefined();
    // If this ever stops being a `printf` of a prefix and `.name`, the expected
    // value below is no longer derivable and this test has to be rewritten rather
    // than quietly keep asserting a stale string.
    expect(serviceNameLine).toMatch(/printf\s+"([a-z-]+)-%s"\s+\.name/);
  });

  const prefix = /printf\s+"([a-z-]+)-%s"\s+\.name/.exec(serviceNameLine ?? '')?.[1];
  const expected = `${prefix}-api-core`;

  const promqlOf = (): readonly string[] => [
    ...allRules.map((r) => r.rule.expr ?? ''),
    ...dashboards.flatMap(([, d]) =>
      flattenPanels(d.panels).flatMap((p) => (p.targets ?? []).map((t) => t.expr ?? '')),
    ),
  ];

  it(`every service_name selector names ${'`'}${expected}${'`'}`, () => {
    const wrong: string[] = [];
    for (const expr of promqlOf()) {
      for (const match of expr.matchAll(/service_name\s*=\s*"([^"]*)"/gu)) {
        const value = match[1] ?? '';
        if (value !== expected) wrong.push(value);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('the API SLO recording rules do select it, so the assertion above is not vacuous', () => {
    const sli = allRules.filter((r) => r.rule.record?.startsWith('jeiger:api_error_ratio:'));
    expect(sli.length).toBeGreaterThan(0);
    for (const r of sli) {
      expect(r.rule.expr).toContain(`service_name="${expected}"`);
    }
  });

  it('02-verify.sh probes the same label, so the acceptance run cannot disagree', () => {
    const verify = readFileSync(join(OBS_DIR, '02-verify.sh'), 'utf8');
    expect(verify).toContain(`service_name=\\"${expected}\\"`);
    expect(verify).not.toMatch(/service_name=\\"(?!jeiger-)/);
  });
});
