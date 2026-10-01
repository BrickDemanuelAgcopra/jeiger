/**
 * A Pro Network's overview — above all, where it is in §27's "Approve/manage"
 * workflow (P100f · `NET-1`).
 *
 * `pending → approved/rejected`, then `suspended`/`closed`. An admin's first
 * question is "can anybody see this yet, and do my groups follow me?", which
 * the status name does not answer, so each status carries a sentence. The
 * administrator's note is not shown: `NetworkSchema` never carries it.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { networkStatusExplanationKey } from '@/lib/network-nav';
import { myNetwork, networkDetail } from '@/lib/server/networks';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks');
  return { title: t('overview.title') };
}

export default async function NetworkOverviewPage({
  params,
}: {
  readonly params: Promise<{ networkId: string }>;
}): Promise<React.JSX.Element> {
  const [{ networkId }, t, tAll] = await Promise.all([
    params,
    getTranslations('networks'),
    getTranslations(),
  ]);
  const mine = await myNetwork(networkId);
  if (mine === undefined) notFound();

  const detail = await networkDetail(networkId);

  return (
    <>
      <PageHeader title={mine.name} description={t('overview.subtitle')} />

      <Panel title={t('overview.approval')}>
        <div className="space-y-2" data-testid="network-status">
          <Badge tone={mine.status === 'approved' ? 'success' : 'warning'}>
            {t(`status.${mine.status}`)}
          </Badge>
          <p className="text-sm text-foreground-muted">
            {tAll(networkStatusExplanationKey(mine.status))}
          </p>
        </div>
      </Panel>

      <Panel title={t('overview.facts')}>
        {detail.ok ? (
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-foreground-muted">{t('fields.slug')}</dt>
              <dd className="font-mono">{detail.data.slug}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('overview.groups')}</dt>
              <dd>{mine.activeGroupCount}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('overview.yourRoles')}</dt>
              <dd className="flex flex-wrap gap-1.5">
                {mine.roles.map((role) => (
                  <Badge key={role} mono size="sm" tone="neutral">
                    {role}
                  </Badge>
                ))}
              </dd>
            </div>
          </dl>
        ) : (
          <ReadNotice reason={detail.reason} />
        )}
      </Panel>
    </>
  );
}
