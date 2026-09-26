/**
 * Integrations (feature map §36 row 1 "keys, rate limits, provider priority,
 * webhooks (retries, logs), error logs", §40 Integrations; `INT-1`; P91d ·
 * TASK-091d; ADR-120).
 *
 * The section's own page is the home of every provider **no child names** —
 * search, calendar, CAPTCHA, identity verification, GIFs, storage, automation
 * and marketing — so each catalogued provider has exactly one place it is
 * edited (`OTHER_KINDS`, swept by `integration-consoles.test.ts`). It also
 * holds the unfiltered error log and the `integrations.*` rules.
 *
 * Reads `permission.api.read`, the node's permission, so the Read-only Auditor
 * sees it; the forms are drawn for `permission.api.manage`.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { INTEGRATION_PROVIDERS } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import {
  ErrorLogPanel,
  PrimariesPanel,
  ProvidersPanels,
} from '@/components/integrations/provider-screen';
import { EmptyNotice, PageHeader, Panel } from '@/components/panel';
import { SectionIndex } from '@/components/shell/section-index';
import {
  KIND_LABEL,
  OTHER_KINDS,
  OTHER_PRIMARIES,
  kindsWithProviders,
} from '@/lib/integration-consoles';
import { navSectionOf } from '@/lib/nav';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { integrationErrors, integrationProviders } from '@/lib/server/integrations';
import { currentSession } from '@/lib/server/roles';
import { errorCursorParam } from '@/lib/webhook-consoles';

export const metadata: Metadata = { title: 'Integrations' };

const PATH = '/integrations';

export default async function IntegrationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const cursor = query['errors'] === 'all' ? errorCursorParam(query['cursor']) : undefined;
  const [session, providers, errors, settings] = await Promise.all([
    currentSession(),
    integrationProviders(),
    integrationErrors({ cursor }),
    listConfig(),
  ]);
  if (session === undefined) notFound();
  const section = navSectionOf(PATH);

  const listed = kindsWithProviders(OTHER_KINDS);
  const vendorless = OTHER_KINDS.filter((kind) => !listed.includes(kind));

  return (
    <>
      <PageHeader
        title="Integrations"
        description={`The ${String(INTEGRATION_PROVIDERS.length)} third parties JEIGER calls: whether each may be used, which may take over when another fails, a ceiling on how often, where each secret lives — plus the platform's outbound webhooks and the public API's applications. Nothing here is changed until somebody writes a row: every provider ships usable, with no priority and no ceiling.`}
      />

      {section === undefined ? null : (
        <Panel title="Sections">
          <SectionIndex section={section} session={session} />
        </Panel>
      )}

      <PrimariesPanel primaries={OTHER_PRIMARIES} />

      <ProvidersPanels
        kinds={listed}
        providers={providers}
        canEdit={can(session, 'permission.api.manage')}
      />

      {vendorless.length === 0 ? null : (
        <Panel title="Families with no vendor">
          <EmptyNotice>
            {vendorless.map((kind) => KIND_LABEL[kind]).join(', ')}: feature map §36 names these and
            no vendor, so nothing is catalogued (PRD §12 q766).
          </EmptyNotice>
        </Panel>
      )}

      <ErrorLogPanel kind={null} page={errors} basePath={PATH} paged={cursor !== undefined} />

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        prefixes={['integrations.']}
        emptyMessage="No integrations.* key is catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
