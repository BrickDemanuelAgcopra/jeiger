/**
 * The switches that decide who may do what with organizations (P101f): each
 * flag's state as stored, each plan cell by key, and where each is edited.
 * Explained, never edited here, and never by a plan's name.
 */

import Link from 'next/link';
import type { Route } from 'next';

import { Panel } from '@/components/panel';
import { ENTERPRISE_FEATURES, ENTERPRISE_FLAGS } from '@/lib/organization-consoles';
import type { listFlags } from '@/lib/server/flags';

export function EnterpriseSwitches({
  flags,
}: {
  readonly flags: Awaited<ReturnType<typeof listFlags>>;
}): React.JSX.Element {
  return (
    <Panel
      title="Who may found one, upload, route and feed"
      description="§27 row 1’s entitlement: three flags and four plan cells, each asked by can() of the founder’s plan (q971)."
    >
      <ul className="space-y-2 text-sm text-foreground-muted">
        {ENTERPRISE_FLAGS.map((entry) => {
          const flag = flags.ok ? flags.data.find((row) => row.key === entry.key) : undefined;
          return (
            <li key={entry.key}>
              Flag <span className="font-mono">{entry.key}</span> is{' '}
              <strong>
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
        {ENTERPRISE_FEATURES.map((entry) => (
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
