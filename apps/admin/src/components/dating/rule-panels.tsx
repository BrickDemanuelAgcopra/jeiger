/**
 * The pieces every Dating console (and the verification rules panel) is made
 * of (P74 · TASK-074): the flags a feature sits behind, the plan cells that
 * sell it, and the config rows it reads — each **explained here and edited
 * where it already is** (`lib/dating-consoles.ts` says why).
 *
 * Server Components; nothing here writes. `RuleSettings` hands the keys to the
 * one config editor (`SettingsScreen`), which draws its own editors for a
 * `permission.config.edit` holder and a sentence for everybody else.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import type { AdminDatingConfigRow, FlagKey } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { DATING_CONSOLES, RULE_EDITORS, type DatingConsole } from '@/lib/dating-consoles';
import type { ConfigSetting } from '@/lib/server/config';
import type { AdminFlag } from '@/lib/server/flags';
import type { ReadResult } from '@/lib/server/read';

/** A mono key, the way the console writes one in prose. */
export function Key({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return <span className="font-mono">{children}</span>;
}

/** An editor named by path, as a link. */
export function EditorLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Link className="text-link underline underline-offset-2" href={href as Route}>
      {children}
    </Link>
  );
}

/** A two-column list of facts: a figure the API resolved and what it is. */
export function Facts({
  items,
}: {
  readonly items: readonly (readonly [string, React.ReactNode])[];
}): React.JSX.Element {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      {items.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-foreground-muted">{term}</dt>
          <dd className="font-mono break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A value as the config editor shows one: JSON, compact. */
export function json(value: unknown): string {
  return value === undefined ? '—' : JSON.stringify(value);
}

/** The stored rows of a key a view resolved, or the sentence for none. */
export function StoredRows({
  rows,
  none,
}: {
  readonly rows: readonly AdminDatingConfigRow[];
  readonly none: React.ReactNode;
}): React.JSX.Element {
  if (rows.length === 0) {
    return <output className="block text-sm text-warning">{none}</output>;
  }
  return (
    <ul className="space-y-0.5 text-xs">
      {rows.map((row) => (
        <li key={row.scope} className="flex flex-wrap gap-x-3">
          <span className="font-mono">{row.scope}</span>
          <span className="font-mono break-all">{json(row.value)}</span>
          <span className="text-foreground-subtle">{row.updatedAt}</span>
        </li>
      ))}
    </ul>
  );
}

const STATE_TONE = {
  disabled: 'neutral',
  enabled: 'success',
  beta: 'uv',
  rollout: 'warning',
} as const;

/**
 * The flags one console's feature sits behind, read-only.
 *
 * A state, not a verdict: a flag in `rollout` or with country targeting is on
 * for some people and off for others, so the table shows the rule and links
 * the editor rather than saying "on".
 */
export function FlagStates({
  flags,
  result,
  title = 'Feature flags',
}: {
  readonly flags: readonly FlagKey[];
  readonly result: ReadResult<AdminFlag[]>;
  readonly title?: string;
}): React.JSX.Element | null {
  if (flags.length === 0) return null;
  return (
    <Panel
      title={title}
      description={
        <>
          Read-only here; each is edited at{' '}
          <EditorLink href={RULE_EDITORS.flags}>System ▸ Feature Flags</EditorLink>, audited, and
          every one ships off.
        </>
      }
    >
      {result.ok ? (
        <DataTable
          caption={`${title}: state and targeting`}
          columns={[
            { key: 'key', header: 'Flag', mono: true },
            { key: 'state', header: 'State' },
            { key: 'targeting', header: 'Targeting', mono: true },
          ]}
          rows={flags.map((key) => {
            const flag = result.data.find((entry) => entry.key === key);
            return {
              key,
              cells: {
                key,
                state:
                  flag === undefined ? (
                    <span className="text-sm text-foreground-muted">not catalogued</span>
                  ) : (
                    <Badge mono size="sm" tone={STATE_TONE[flag.state]}>
                      {flag.state === 'rollout' ? `rollout ${flag.rolloutPct}%` : flag.state}
                    </Badge>
                  ),
                targeting: flag === undefined ? '—' : targetingSummary(flag),
              },
            };
          })}
          empty="No flags."
        />
      ) : (
        <ReadNotice reason={result.reason} />
      )}
    </Panel>
  );
}

function targetingSummary(flag: AdminFlag): string {
  const parts = Object.entries(flag.targeting).filter(
    ([, value]) => !(Array.isArray(value) && value.length === 0),
  );
  return parts.length === 0 ? 'everybody the state admits' : json(Object.fromEntries(parts));
}

/** The plan cells a feature is sold by, named and linked — never restated. */
export function GrantList({
  grants,
  children,
}: {
  readonly grants: readonly string[];
  readonly children?: React.ReactNode;
}): React.JSX.Element | null {
  if (grants.length === 0) return null;
  return (
    <Panel
      title="Plan grants"
      description={
        <>
          Entitlement-matrix cells, edited per plan at{' '}
          <EditorLink href={RULE_EDITORS.grants}>Subscriptions ▸ Entitlements</EditorLink>. No code
          names a plan.
        </>
      }
    >
      <ul className="flex flex-wrap gap-1.5">
        {grants.map((grant) => (
          <li key={grant}>
            <Badge mono size="sm">
              {grant}
            </Badge>
          </li>
        ))}
      </ul>
      {children === undefined ? null : (
        <div className="mt-3 text-sm text-foreground-muted">{children}</div>
      )}
    </Panel>
  );
}

/** One console's config rows through the one config editor. */
export function RuleSettings({
  console: name,
  settings,
  canEdit,
}: {
  readonly console: DatingConsole;
  readonly settings: ReadResult<ConfigSetting[]>;
  readonly canEdit: boolean;
}): React.JSX.Element | null {
  const { keys } = DATING_CONSOLES[name];
  if (keys.length === 0) return null;
  return (
    <SettingsScreen
      settings={settings}
      canEdit={canEdit}
      keys={keys}
      emptyMessage="None of these keys is catalogued, which means the config seed has not been run against this database."
    />
  );
}
