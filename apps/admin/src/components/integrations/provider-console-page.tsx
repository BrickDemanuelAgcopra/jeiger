/**
 * One Integrations provider child — Maps, Payments, Email/SMS/Push, AI
 * Providers, POS/CRM, Zoom, Game Server — drawn from its `PROVIDER_CONSOLES`
 * row (P91d · TASK-091d). Each route file is this component with its slug.
 *
 * Reads `permission.api.read`; the forms are drawn for `permission.api.manage`;
 * the config keys a row names are edited through `SettingsScreen` under
 * `permission.config.edit`, the one write path every config row has.
 */

import { notFound } from 'next/navigation';
import type { IntegrationErrorPage, IntegrationKind } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import {
  ErrorLogPanel,
  PrimariesPanel,
  ProvidersPanels,
} from '@/components/integrations/provider-screen';
import { EmptyNotice, PageHeader, Panel } from '@/components/panel';
import {
  PROVIDER_CONSOLES,
  kindsWithProviders,
  type ProviderConsole,
  type ProviderConsoleSlug,
} from '@/lib/integration-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { integrationErrors, integrationProviders } from '@/lib/server/integrations';
import type { ReadResult } from '@/lib/server/read';
import { currentSession } from '@/lib/server/roles';
import { errorCursorParam } from '@/lib/webhook-consoles';

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function ProviderConsolePage({
  slug,
  searchParams,
}: {
  readonly slug: ProviderConsoleSlug;
  readonly searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  const entry: ProviderConsole = PROVIDER_CONSOLES[slug];
  const path = `/integrations/${slug}`;
  const query = await searchParams;
  const [session, providers] = await Promise.all([currentSession(), integrationProviders()]);
  if (session === undefined) notFound();

  const logged = kindsWithProviders(entry.kinds);
  const pagedKind = logged.find((kind) => kind === query['errors']);
  const cursor = pagedKind === undefined ? undefined : errorCursorParam(query['cursor']);
  const [errors, settings] = await Promise.all([
    errorPages(logged, pagedKind, cursor),
    entry.keys.length === 0 ? Promise.resolve(undefined) : listConfig(),
  ]);

  return (
    <>
      <PageHeader title={entry.label} description={entry.description} />

      {entry.question === undefined ? null : (
        <Panel title="Nothing to configure yet">
          <EmptyNotice>
            Feature map §36 names {entry.kinds.join(' and ')} as families and no vendor, and the
            provider catalogue does not invent one ({entry.question}). A connector arrives as a
            catalogue entry, and then appears here with its switch and ceiling.
          </EmptyNotice>
        </Panel>
      )}

      <PrimariesPanel primaries={entry.primaries} />

      {logged.length === 0 ? null : (
        <ProvidersPanels
          kinds={logged}
          providers={providers}
          canEdit={can(session, 'permission.api.manage')}
        />
      )}

      {settings === undefined ? null : (
        <SettingsScreen
          settings={settings}
          canEdit={can(session, 'permission.config.edit')}
          keys={entry.keys}
          emptyMessage="None of these keys is catalogued, which means the config seed has not been run against this database."
        />
      )}

      {logged.map((kind) => {
        const page = errors.get(kind);
        return page === undefined ? null : (
          <ErrorLogPanel
            key={kind}
            kind={kind}
            page={page}
            basePath={path}
            paged={kind === pagedKind && cursor !== undefined}
          />
        );
      })}
    </>
  );
}

/**
 * One error page per kind — the API filters and pages by one kind, so a child
 * with three kinds reads three pages rather than merging somebody else's (P55).
 */
export async function errorPages(
  kinds: readonly IntegrationKind[],
  pagedKind: IntegrationKind | undefined,
  cursor: string | undefined,
): Promise<Map<IntegrationKind, ReadResult<IntegrationErrorPage>>> {
  const pages = await Promise.all(
    kinds.map(
      async (kind) =>
        [
          kind,
          await integrationErrors({ kind, cursor: kind === pagedKind ? cursor : undefined }),
        ] as const,
    ),
  );
  return new Map(pages);
}
