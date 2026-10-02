/**
 * The flags and plan cells an enterprise advertising console explains (P101j),
 * each with its stored state — edited where they always are: flags at System ▸
 * Feature Flags, plan cells at Subscriptions ▸ Entitlements.
 */

import Link from 'next/link';
import type { Route } from 'next';

import { Panel } from '@/components/panel';
import type { ExplainedSwitch } from '@/lib/enterprise-ads-consoles';
import type { listFlags } from '@/lib/server/flags';

export function AdsSwitches({
  title,
  description,
  flags,
  flagKeys,
  features,
}: {
  readonly title: string;
  readonly description: string;
  readonly flags: Awaited<ReturnType<typeof listFlags>>;
  readonly flagKeys: readonly ExplainedSwitch<string>[];
  readonly features: readonly ExplainedSwitch<string>[];
}): React.JSX.Element {
  return (
    <Panel title={title} description={description}>
      <ul className="space-y-2 text-sm text-foreground-muted" data-testid="ads-switches">
        {flagKeys.map((entry) => {
          const flag = flags.ok ? flags.data.find((row) => row.key === entry.key) : undefined;
          return (
            <li key={entry.key}>
              Flag <span className="font-mono">{entry.key}</span> is{' '}
              <strong data-testid={`flag-state-${entry.key}`}>
                {!flags.ok
                  ? 'unreadable here'
                  : flag === undefined
                    ? 'not catalogued in this database'
                    : flag.state}
              </strong>
              . {entry.decides}
            </li>
          );
        })}
        {features.map((entry) => (
          <li key={entry.key}>
            Plan cell <span className="font-mono">{entry.key}</span>. {entry.decides}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-foreground-muted">
        Flags are edited at{' '}
        <Link
          className="text-link underline underline-offset-2"
          href={'/system/feature-flags' as Route}
        >
          System ▸ Feature Flags
        </Link>{' '}
        and plan cells at{' '}
        <Link
          className="text-link underline underline-offset-2"
          href={'/subscriptions/entitlements' as Route}
        >
          Subscriptions ▸ Entitlements
        </Link>
        .
      </p>
    </Panel>
  );
}
