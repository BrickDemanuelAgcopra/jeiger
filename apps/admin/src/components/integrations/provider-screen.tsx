/**
 * The screen seven Integrations children and the section page draw (P91d ·
 * `INT-1`; feature map §36 row 1 "keys, rate limits, provider priority …
 * error logs"; ADR-120): the providers of some kinds, their forms, where the
 * primary is chosen, and each kind's error log.
 *
 * One component, a row of `PROVIDER_CONSOLES` per page (the P89c "one table"
 * rule), so Maps and Zoom cannot drift into two different ideas of what a
 * provider row shows.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import {
  INTEGRATION_PROVIDERS,
  type IntegrationErrorPage,
  type IntegrationKind,
  type IntegrationProvider,
} from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { CredentialForms, ProviderForm } from '@/components/integrations/provider-forms';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { Dash, DataTable } from '@/components/table';
import {
  KIND_LABEL,
  providerControls,
  secretSentence,
  type PrimaryChoice,
} from '@/lib/integration-consoles';
import type { ReadResult } from '@/lib/server/read';

export function ProvidersPanels({
  kinds,
  providers,
  canEdit,
}: {
  readonly kinds: readonly IntegrationKind[];
  readonly providers: ReadResult<IntegrationProvider[]>;
  readonly canEdit: boolean;
}): React.JSX.Element {
  if (!providers.ok) {
    return (
      <Panel title="Providers">
        <ReadNotice reason={providers.reason} />
      </Panel>
    );
  }

  return (
    <>
      {kinds.map((kind) => {
        const rows = providers.data.filter((provider) => provider.kind === kind);
        const catalogued = INTEGRATION_PROVIDERS.some((entry) => entry.kind === kind);
        return (
          <Panel
            key={kind}
            title={KIND_LABEL[kind]}
            description={
              rows[0]?.failover === true
                ? 'Reads a failover order: the primary first, then every enabled provider with a priority.'
                : 'Never fails over — each call goes to the one provider its subsystem names.'
            }
          >
            {rows.length === 0 ? (
              <EmptyNotice>
                {catalogued
                  ? 'The API listed none of this kind’s catalogued providers.'
                  : 'No vendor of this kind is catalogued, so there is nothing to switch on or configure.'}
              </EmptyNotice>
            ) : (
              <div className="space-y-6">
                <DataTable
                  caption={`${KIND_LABEL[kind]} providers: whether each may be used, its failover priority, its ceiling and where its secret lives.`}
                  empty="No providers."
                  columns={[
                    { key: 'provider', header: 'Provider' },
                    { key: 'enabled', header: 'Used' },
                    { key: 'priority', header: 'Priority', numeric: true },
                    { key: 'ceiling', header: 'Calls/min', numeric: true },
                    { key: 'secret', header: 'Secret' },
                    { key: 'updated', header: 'Changed', mono: true },
                  ]}
                  rows={rows.map((provider) => ({
                    key: provider.key,
                    cells: {
                      provider: (
                        <span className="flex flex-col">
                          <span>{provider.label}</span>
                          <span className="font-mono text-xs text-foreground-muted">
                            {provider.key}
                          </span>
                        </span>
                      ),
                      enabled: provider.enabled ? (
                        <Badge size="sm">on</Badge>
                      ) : (
                        <Badge size="sm" tone="warning">
                          off
                        </Badge>
                      ),
                      priority: provider.priority === null ? <Dash /> : String(provider.priority),
                      ceiling:
                        provider.rateLimitPerMinute === null ? (
                          <span className="text-foreground-subtle">none</span>
                        ) : (
                          provider.rateLimitPerMinute.toLocaleString('en-GB')
                        ),
                      secret: (
                        <span
                          className={provider.configured ? undefined : 'text-warning'}
                          data-testid={`secret-${provider.key}`}
                        >
                          {secretSentence(provider)}
                        </span>
                      ),
                      updated:
                        provider.updatedAt === null ? (
                          <span className="text-foreground-subtle">as shipped</span>
                        ) : (
                          provider.updatedAt.slice(0, 16).replace('T', ' ')
                        ),
                    },
                  }))}
                />
                {canEdit
                  ? rows.map((provider) => (
                      <section
                        key={provider.key}
                        aria-label={`Edit ${provider.label}`}
                        className="space-y-3 border-t border-border pt-4"
                      >
                        <h3 className="text-sm font-medium">{provider.label}</h3>
                        <ProviderForm csrfField={<CsrfField />} provider={provider} />
                        {providerControls(provider).credential ? (
                          <CredentialForms csrfField={<CsrfField />} provider={provider} />
                        ) : null}
                      </section>
                    ))
                  : null}
              </div>
            )}
          </Panel>
        );
      })}
      {canEdit ? null : (
        <EmptyNotice>
          Changing a provider needs permission.api.manage; you can read every row.
        </EmptyNotice>
      )}
    </>
  );
}

/** Where each subsystem's *primary* is chosen — explained, and edited on its own screen. */
export function PrimariesPanel({
  primaries,
}: {
  readonly primaries: readonly PrimaryChoice[];
}): React.JSX.Element | null {
  if (primaries.length === 0) return null;
  return (
    <Panel
      title="Which provider is the primary"
      description="A row here decides whether a provider may be used and whether it is a failover candidate. The primary is the subsystem’s own setting."
    >
      <ul className="space-y-1 text-sm">
        {primaries.map((primary) => (
          <li key={primary.key}>
            <span className="font-mono">{primary.key}</span> —{' '}
            {primary.editedAt === null ? (
              <span className="text-foreground-muted">edited below, on this screen.</span>
            ) : (
              <>
                <span className="text-foreground-muted">edited at </span>
                <Link href={primary.editedAt as Route} className="underline underline-offset-4">
                  {primary.editedAt}
                </Link>
              </>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * One kind's error log, newest first. A code, never a vendor's message — the
 * message can carry a recipient or a prompt, so the API never stores it.
 */
export function ErrorLogPanel({
  kind,
  page,
  basePath,
  paged,
}: {
  /** `null` is every provider's errors, unfiltered — the section page's log. */
  readonly kind: IntegrationKind | null;
  readonly page: ReadResult<IntegrationErrorPage>;
  /** The page this panel sits on, for its "older" link. */
  readonly basePath: string;
  /** True when this panel is showing a page past the first. */
  readonly paged: boolean;
}): React.JSX.Element {
  const name = kind === null ? 'Provider' : KIND_LABEL[kind];
  return (
    <Panel
      title={`${name} errors`}
      description="Failed provider calls, newest first, pruned after integrations.error_log_retention_days."
    >
      {page.ok ? (
        <div className="space-y-2">
          <DataTable
            caption={`Recent ${name} failures.`}
            empty={paged ? 'Nothing older.' : 'No failure has been recorded.'}
            columns={[
              { key: 'at', header: 'When', mono: true },
              { key: 'provider', header: 'Provider', mono: true },
              { key: 'operation', header: 'Operation', mono: true },
              { key: 'code', header: 'Code', mono: true },
            ]}
            rows={page.data.items.map((error) => ({
              key: error.id,
              cells: {
                at: error.occurredAt.slice(0, 19).replace('T', ' '),
                provider: error.provider,
                operation: error.operation,
                code: error.code,
              },
            }))}
          />
          <p className="flex gap-4 text-sm">
            {paged ? (
              <Link href={basePath as Route} className="underline underline-offset-4">
                Newest
              </Link>
            ) : null}
            {page.data.nextCursor === null ? null : (
              <Link
                href={
                  `${basePath}?errors=${kind ?? 'all'}&cursor=${encodeURIComponent(page.data.nextCursor)}` as Route
                }
                className="underline underline-offset-4"
              >
                Older {name.toLowerCase()} errors
              </Link>
            )}
          </p>
        </div>
      ) : (
        <ReadNotice reason={page.reason} />
      )}
    </Panel>
  );
}
