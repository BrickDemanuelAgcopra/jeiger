/**
 * The panels every AI screen shares (`AI-1`, feature map §33, §40 · P84d).
 *
 * Server Components; nothing here writes. `components/dating/rule-panels.tsx`'s
 * shape — and its `Facts`, `Key`, `EditorLink` and `json` are imported from
 * there rather than copied, because a second `<dl>` with the same three classes
 * is a second thing to restyle. The name says "dating" and the file is the
 * console's shared vocabulary; Content ▸ Q&A already imports `FlagStates` from
 * it for the same reason.
 */

import type { Route } from 'next';
import Link from 'next/link';
import { Badge } from '@jeiger/ui';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Facts, FlagStates, GrantList, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import {
  AI_CONSOLES,
  AI_RULE_EDITORS,
  CAPABILITY_BLURB,
  CAPABILITY_REASON,
  ELSEWHERE,
  type AiConsole,
} from '@/lib/ai-consoles';
import type { AiCapabilityStatus, AiStatus, AiUsageReport } from '@/lib/server/ai';
import type { ConfigSetting } from '@/lib/server/config';
import type { AdminFlag } from '@/lib/server/flags';
import type { ReadResult } from '@/lib/server/read';

/**
 * The kill switch and what each capability can currently do.
 *
 * Shown on every screen that depends on a model answering, because "the
 * feature is on and nothing happens" is otherwise a question with five
 * possible answers and no way to tell them apart. `ai.enabled` false is the
 * first of them and short-circuits every call in the platform.
 *
 * `only` narrows the table to the capabilities a screen actually uses — the
 * profile screens want `vision`, Search wants `embed` — because a row an
 * operator cannot act on is a row that makes the useful ones harder to find.
 */
export function CapabilityPanel({
  status,
  only,
  title = 'Providers and models',
}: {
  readonly status: ReadResult<AiStatus>;
  readonly only?: readonly string[];
  readonly title?: string;
}): React.JSX.Element {
  return (
    <Panel
      title={title}
      description="GET /admin/ai/status. Read-only: the switch and the provider choice are config rows."
    >
      {status.ok ? (
        <div className="space-y-3">
          <KillSwitch enabled={status.data.enabled} />
          <CapabilityTable
            rows={status.data.capabilities.filter(
              (row) => only === undefined || only.includes(row.capability),
            )}
          />
          <p className="text-xs text-foreground-muted">
            A credential is an environment value and never a config row, so a vendor whose key is
            not deployed reads <Key>no_key</Key> here and is <em>unavailable</em> rather than
            broken. <Key>ai.providers</Key>, <Key>ai.models</Key> and <Key>ai.enabled</Key> are
            edited at <EditorLink href={AI_RULE_EDITORS.prompts}>AI ▸ Models/Prompts</EditorLink>,
            through the same audited config editor as everything else.
          </p>
        </div>
      ) : (
        <ReadNotice reason={status.reason} />
      )}
    </Panel>
  );
}

function KillSwitch({ enabled }: { readonly enabled: boolean }): React.JSX.Element {
  return (
    <p className="text-sm" data-testid="ai-kill-switch">
      <Badge mono size="sm" tone={enabled ? 'success' : 'neutral'}>
        {enabled ? 'ai.enabled = true' : 'ai.enabled = false'}
      </Badge>{' '}
      {enabled
        ? 'Calls reach a provider where one is configured for the capability.'
        : 'Every AI call in the platform is refused before any provider is reached, whatever a flag, a plan or a prompt says.'}
    </p>
  );
}

function CapabilityTable({
  rows,
}: {
  readonly rows: readonly AiCapabilityStatus[];
}): React.JSX.Element {
  if (rows.length === 0) {
    return <EmptyNotice>The API reported no capabilities, which should not happen.</EmptyNotice>;
  }
  return (
    <TableScroll>
      <DataTable
        caption="Each AI capability, its provider and model, and why it is unavailable"
        columns={[
          { key: 'capability', header: 'Capability', mono: true },
          { key: 'provider', header: 'Provider', mono: true },
          { key: 'model', header: 'Model', mono: true },
          { key: 'state', header: 'State' },
          { key: 'why', header: 'What it is for, and why not' },
        ]}
        empty="No capabilities."
        rows={rows.map((row) => ({
          key: row.capability,
          cells: {
            capability: row.capability,
            provider: row.provider ?? <Dash />,
            model: row.model ?? <Dash />,
            state: (
              <Badge mono size="sm" tone={row.available ? 'success' : 'neutral'}>
                {row.available ? 'available' : 'unavailable'}
              </Badge>
            ),
            why: (
              <span className="text-sm">
                {CAPABILITY_BLURB[row.capability] ?? ''}
                {row.available || row.reason === null ? null : (
                  <>
                    {' '}
                    <span className="text-foreground-muted">
                      {/*
                       * The raw value where the API answers a fifth reason:
                       * an unknown remedy should read as itself rather than
                       * take the panel down.
                       */}
                      {CAPABILITY_REASON[row.reason] ?? row.reason}
                    </span>
                  </>
                )}
              </span>
            ),
          },
        }))}
      />
    </TableScroll>
  );
}

/**
 * Rules this screen explains and another screen edits.
 *
 * Not a second editor — see `lib/ai-consoles.ts`. The link is the whole point:
 * an operator who came here looking for the grounded answer's prompt needs to
 * be told where it is written from, not shown a second form that writes the
 * same row.
 */
export function ElsewherePanel({
  keys,
  children,
}: {
  readonly keys: readonly (keyof typeof ELSEWHERE)[];
  readonly children?: React.ReactNode;
}): React.JSX.Element | null {
  if (keys.length === 0) return null;
  return (
    <Panel
      title="Rules this screen does not edit"
      description="One config row has one home. These belong to the console whose operator manages the feature."
    >
      {children}
      <ul className="space-y-1 text-sm">
        {keys.map((key) => (
          <li key={key}>
            <Key>{key}</Key> —{' '}
            <Link href={ELSEWHERE[key] as Route} className="underline underline-offset-4">
              {ELSEWHERE[key]}
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * Whether the prompt a config row *names* has actually been written.
 *
 * Every P84 feature ships with its prompt key **named and unregistered**
 * (q586, q592, q593), so the honest sentence on a fresh deployment is not "AI
 * is off" but "nobody has written the copy yet". A screen that only printed the
 * key would leave an operator to cross-reference it against the prompt list by
 * hand, and that is the one question they came here with.
 *
 * The key is **resolved from the config row**, never written here. An operator
 * who changed `event.ai_draft_prompt_key` must see the key their deployment
 * actually asks for; a constant in this file would go on reporting the
 * catalogue's default as registered or missing, confidently and wrongly.
 */
export function PromptStatus({
  configKey,
  settings,
  registered,
  what,
}: {
  readonly configKey: string;
  readonly settings: ReadResult<
    readonly {
      readonly key: string;
      readonly default?: unknown;
      readonly rows: readonly { readonly scope: string; readonly value: unknown }[];
    }[]
  >;
  readonly registered: ReadResult<readonly string[]>;
  readonly what: string;
}): React.JSX.Element {
  const promptKey = resolvePromptKey(settings, configKey);

  if (promptKey === undefined) {
    return (
      <p className="text-sm" data-testid={`prompt-status-${configKey}`}>
        <Key>{configKey}</Key>{' '}
        <span className="text-foreground-muted">
          names no prompt in this deployment, so {what} answers nothing.
        </span>
      </p>
    );
  }

  const known = registered.ok ? registered.data.includes(promptKey) : undefined;
  return (
    <p className="text-sm" data-testid={`prompt-status-${configKey}`}>
      <Key>{configKey}</Key> → <Key>{promptKey}</Key>{' '}
      {known === undefined ? (
        <span className="text-foreground-muted">— the prompt list could not be read.</span>
      ) : known ? (
        <Badge mono size="sm" tone="success">
          registered
        </Badge>
      ) : (
        <>
          <Badge mono size="sm" tone="warning">
            not written
          </Badge>{' '}
          <span className="text-foreground-muted">
            {what} answers nothing until somebody writes this prompt at{' '}
            <EditorLink href={AI_RULE_EDITORS.prompts}>AI ▸ Models/Prompts</EditorLink>.
          </span>
        </>
      )}
    </p>
  );
}

/**
 * The prompt key a config row resolves to: the global row where one has been
 * written, the catalogue's default otherwise.
 *
 * Only the global scope, because these five keys are catalogued `scope:
 * 'global'` — a screen that summed a per-region override would be reporting a
 * resolution the engine does not perform.
 */
function resolvePromptKey(
  settings: ReadResult<
    readonly {
      readonly key: string;
      readonly default?: unknown;
      readonly rows: readonly { readonly scope: string; readonly value: unknown }[];
    }[]
  >,
  configKey: string,
): string | undefined {
  if (!settings.ok) return undefined;
  const setting = settings.data.find((entry) => entry.key === configKey);
  if (setting === undefined) return undefined;
  const written = setting.rows.find((row) => row.scope === 'global')?.value;
  const value = typeof written === 'string' ? written : setting.default;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The bottom half every AI child screen shares: flags, grants, config.
 *
 * In that order, and always that order, because it is the order the questions
 * come in — is the feature switched on at all, who is sold it, and how is it
 * tuned. `RuleSettings` does the same job for the Dating consoles; this one
 * takes an {@link AiConsole} and is otherwise identical, down to the empty
 * message, which names the *seed* rather than the API because an empty
 * catalogue means `db:seed` has not run.
 */
export function AiConsoleRules({
  console: name,
  settings,
  flags,
  canEdit,
  grantNote,
}: {
  readonly console: AiConsole;
  readonly settings: ReadResult<ConfigSetting[]>;
  readonly flags: ReadResult<AdminFlag[]>;
  readonly canEdit: boolean;
  readonly grantNote?: React.ReactNode;
}): React.JSX.Element {
  const rules = AI_CONSOLES[name];
  return (
    <>
      <FlagStates flags={rules.flags} result={flags} />
      <GrantList grants={rules.grants}>{grantNote}</GrantList>
      {rules.keys.length === 0 ? null : (
        <SettingsScreen
          settings={settings}
          canEdit={canEdit}
          keys={rules.keys}
          emptyMessage="None of these keys is catalogued, which means the config seed has not been run against this database."
        />
      )}
    </>
  );
}

/**
 * A child of §33 whose feature is a later task.
 *
 * P55's rule: a child whose feature is somebody else's work **names that task**
 * rather than rendering an empty table, because an empty table reads as "this
 * has never been used" — the one thing a console must never say by accident.
 * Used inside a screen that also has something real to show, which is why it is
 * a panel and not a whole page.
 *
 * ## Why `question` exists, added at P85e
 *
 * Some of §33 is not a later task: it is a row of a feature map and **no
 * document says what it would do**. Response-quality badges are the case that
 * forced this — `ServiceMetrics.qualityScore` is `null` and PRD §12 q526 says
 * so, and there is no task in `Pending_Tasks.md` that owns writing a scorer.
 * Naming the nearest plausible task would be worse than naming nothing: an
 * operator would go and read that task and not find it there.
 *
 * So a panel names a task, an open question, or both — and the union type is
 * what stops a future edit shipping one that names neither, which would render
 * "Not built yet." and defeat the whole rule.
 */
export function PlannedPanel({
  title,
  task,
  question,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
} & (
  | { readonly task: string; readonly question?: string }
  | { readonly task?: undefined; readonly question: string }
)): React.JSX.Element {
  const owner = [task, question].filter((part) => part !== undefined).join(', ');
  return (
    <Panel title={title} description={`Not built yet — ${owner}.`}>
      <p className="text-sm text-foreground-muted">{children}</p>
    </Panel>
  );
}

/* ------------------------------------------------------------------- money */

/**
 * Micro-units of a currency as money.
 *
 * `costMicros` is millionths of one unit because token prices are fractions of
 * a cent and minor units are too coarse to add up without losing money to
 * rounding. Four decimal places, so a figure smaller than a cent reads as
 * itself rather than as nothing.
 */
export function money(costMicros: number, currency: string): string {
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(costMicros / 1_000_000);
}

/** One slice of the usage report, as a table. */
export function UsageSlice({
  title,
  description,
  buckets,
  empty,
  label,
}: {
  readonly title: string;
  readonly description: string;
  readonly buckets: AiUsageReport['byDay'];
  readonly empty: string;
  /** Renders the bucket key. `byUser`'s two special keys are not ids. */
  readonly label?: (key: string) => React.ReactNode;
}): React.JSX.Element {
  return (
    <Panel title={title} description={description}>
      <TableScroll>
        <DataTable
          caption={`${title}: calls, errors, tokens and cost`}
          columns={[
            { key: 'key', header: 'Bucket', mono: true },
            { key: 'calls', header: 'Calls', numeric: true },
            { key: 'errors', header: 'Errors', numeric: true },
            { key: 'input', header: 'Input tokens', numeric: true },
            { key: 'output', header: 'Output tokens', numeric: true },
            { key: 'cost', header: 'Cost', numeric: true },
          ]}
          empty={empty}
          rows={buckets.map((bucket) => ({
            key: bucket.key,
            cells: {
              key: label === undefined ? bucket.key : label(bucket.key),
              calls: bucket.calls.toLocaleString('en'),
              errors: bucket.errors.toLocaleString('en'),
              input: bucket.inputTokens.toLocaleString('en'),
              output: bucket.outputTokens.toLocaleString('en'),
              cost: money(bucket.costMicros, bucket.currency),
            },
          }))}
        />
      </TableScroll>
    </Panel>
  );
}

/** The window's totals, and the caveat when more than one currency is in it. */
export function UsageTotals({ report }: { readonly report: AiUsageReport }): React.JSX.Element {
  const mixed = report.currencies.length > 1;
  return (
    <div className="space-y-3">
      <Facts
        items={[
          ['Window', `${report.from} to ${report.to} (UTC)`],
          ['Calls', report.totals.calls.toLocaleString('en')],
          ['Errors', report.totals.errors.toLocaleString('en')],
          ['Input tokens', report.totals.inputTokens.toLocaleString('en')],
          ['Output tokens', report.totals.outputTokens.toLocaleString('en')],
          ['Cost', money(report.totals.costMicros, report.totals.currency)],
        ]}
      />
      {mixed ? (
        <p className="text-xs text-warning" data-testid="mixed-currencies">
          This window holds {report.currencies.join(', ')}. The total adds them together and is
          indicative only — this module holds no FX rate and will not invent one.
        </p>
      ) : null}
      <p className="text-xs text-foreground-muted">
        A model with no <Key>ai.model_pricing</Key> entry records zero cost rather than a guess, so
        a window with calls and no cost means a price has not been entered.
      </p>
    </div>
  );
}
