/**
 * §40 Advertising ▸ Audiences (P101j · `ADS-3` over P101g; feature map §26
 * row 4 Super Admin "audience rules, creative engine"; ADR-145).
 *
 * Two halves, both `permission.ad.read`:
 *
 * - **Audience rules** — every organization's audiences, each rule shown by
 *   its kind and its bounds (how many locations it names, over how many days)
 *   and never the ids it picks; nothing anywhere says who matches one, so
 *   neither does this page. An audience is its organization's and is not
 *   edited here.
 * - **The creative engine's review queue** — variants waiting for review,
 *   oldest first (`status=in_review`), and every other status by its tab;
 *   each is decided on its own page (`permission.ad.manage`).
 *
 * The two switches and `ads.audiences` are explained and edited here.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { SettingsScreen } from '@/components/config/settings-screen';
import { AdsSwitches } from '@/components/enterprise-ads/ads-switches';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager } from '@/components/pager';
import { DataTable } from '@/components/table';
import { AD_CONSOLES } from '@/lib/ad-consoles';
import {
  AUDIENCES_PATH,
  CREATIVE_QUEUES,
  ENTERPRISE_ADS_FLAGS,
  audienceRuleSummary,
  creativePath,
  creativeStatusOf,
} from '@/lib/enterprise-ads-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { ENTERPRISE_ADS_PAGE_SIZE, audiencePage, creativePage } from '@/lib/server/enterprise-ads';
import { listFlags } from '@/lib/server/flags';
import { listOrganizations } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Audiences' };

const KIND_LABELS = { standard: 'Standard', co_branded: 'Co-branded', dynamic: 'Dynamic' } as const;

function offsetOf(value: unknown): number {
  return Math.max(0, Number(typeof value === 'string' ? value : 0) || 0);
}

export default async function AudiencesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = creativeStatusOf(params['creatives']) ?? 'in_review';
  const audienceOffset = offsetOf(params['offset']);
  const creativeOffset = offsetOf(params['creativeOffset']);

  const [session, audiences, creatives, flags, settings, organizations] = await Promise.all([
    currentSession(),
    audiencePage({ organizationId: undefined, offset: audienceOffset }),
    creativePage({ status, offset: creativeOffset }),
    listFlags(),
    listConfig(),
    listOrganizations({ status: undefined, cursor: undefined, limit: 100 }),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');
  const names = new Map(
    (organizations.ok ? organizations.data.items : []).map((organization) => [
      organization.id,
      organization.name,
    ]),
  );
  const organizationName = (id: string): string =>
    names.get(id) ?? 'An organization that was closed';

  return (
    <>
      <PageHeader
        title="Audiences"
        description="Enterprise organizations’ audience rules, and the creative engine’s review queue. Reading needs permission.ad.read; deciding a variant needs permission.ad.manage."
      />

      <Panel
        title="Audience rules"
        description="Each rule by its kind and bounds. Nobody’s membership is stored or shown — nothing can say who matches."
      >
        {!audiences.ok ? (
          <ReadNotice reason={audiences.reason} />
        ) : (
          <>
            <DataTable
              caption="Audiences"
              columns={[
                { key: 'organization', header: 'Organization' },
                { key: 'name', header: 'Audience' },
                { key: 'rules', header: 'Rules (all must match)' },
                { key: 'using', header: 'Campaigns using it', numeric: true },
              ]}
              rows={audiences.data.items.map((audience) => ({
                key: audience.id,
                cells: {
                  organization: organizationName(audience.organizationId),
                  name: audience.name,
                  rules: (
                    <ul className="list-disc pl-4" data-testid={`audience-rules-${audience.id}`}>
                      {audience.rules.map((rule) => (
                        <li key={rule.kind}>{audienceRuleSummary(rule)}</li>
                      ))}
                    </ul>
                  ),
                  using: audience.campaignsUsing,
                },
              }))}
              empty={<EmptyNotice>No organization has an audience yet.</EmptyNotice>}
            />
            <Pager
              path={AUDIENCES_PATH}
              params={{ creatives: status }}
              offset={audienceOffset}
              shown={audiences.data.items.length}
              total={audiences.data.total}
              pageSize={ENTERPRISE_ADS_PAGE_SIZE}
            />
          </>
        )}
      </Panel>

      <Panel
        title="Creative review"
        description="Variants of enterprise campaigns. A co-branded one reaches review only after its partner listing agreed; every variant is reviewed before it serves."
      >
        <nav aria-label="Variant state" className="mb-4 flex flex-wrap gap-4 text-sm">
          {CREATIVE_QUEUES.map((queue) => (
            <Link
              key={queue}
              href={`${AUDIENCES_PATH}?creatives=${queue}` as Route}
              aria-current={queue === status ? 'page' : undefined}
              className={
                queue === status
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {queue === 'in_review' ? 'Waiting for review' : queue.replaceAll('_', ' ')}
            </Link>
          ))}
        </nav>
        {!creatives.ok ? (
          <ReadNotice reason={creatives.reason} />
        ) : (
          <>
            <DataTable
              caption={`Variants — ${status.replaceAll('_', ' ')}`}
              columns={[
                { key: 'headline', header: 'Headline' },
                { key: 'organization', header: 'Organization' },
                { key: 'kind', header: 'Kind' },
                { key: 'status', header: 'Status' },
              ]}
              rows={creatives.data.items.map((variant) => ({
                key: variant.id,
                cells: {
                  headline: (
                    <Link
                      href={creativePath(variant.id) as Route}
                      className="text-link underline underline-offset-2"
                      data-testid={`creative-link-${variant.id}`}
                    >
                      {variant.headline}
                    </Link>
                  ),
                  organization: organizationName(variant.organizationId),
                  kind: KIND_LABELS[variant.kind],
                  status: <Badge>{variant.status.replaceAll('_', ' ')}</Badge>,
                },
              }))}
              empty={<EmptyNotice>No variant is in this state.</EmptyNotice>}
            />
            <Pager
              path={AUDIENCES_PATH}
              params={{ creatives: status }}
              offset={creativeOffset}
              shown={creatives.data.items.length}
              total={creatives.data.total}
              pageSize={ENTERPRISE_ADS_PAGE_SIZE}
            />
          </>
        )}
      </Panel>

      <AdsSwitches
        title="Whether audiences and variants are used"
        description="Two flags, each asked in the service at every act that begins something."
        flags={flags}
        flagKeys={ENTERPRISE_ADS_FLAGS.filter(
          (entry) => entry.key === 'ads_audiences' || entry.key === 'ads_creative_engine',
        )}
        features={[]}
      />

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={[...AD_CONSOLES.audiences.keys]}
        emptyMessage="ads.audiences is not catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
