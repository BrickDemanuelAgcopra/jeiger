/**
 * A campaign's partner network reach (P106q · `MON-3`; feature map §39
 * "Syndicated / off-platform advertising": businesses "opt-in to network
 * reach"; ADR-166 §2), drawn on the campaign's own page.
 *
 * Where it stands (opted in since, withdrawn on), the networks it is carried
 * to and where each sync got to, and what each network delivered and spent
 * by day — never the network's share, which the API does not answer a
 * business. The one control is `reachControlOf`'s; a reason not to offer
 * Opt in is a sentence, and the gate's own notice where `can()` refuses.
 */

import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import type { AdCampaign, AdNetworkReach, GateOutcome } from '@jeiger/contracts';

import { AdsStartNotice } from '@/components/ads/ads-header';
import { ReachButton } from '@/components/ads/placement-forms';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { reachControlOf, reachDayRows } from '@/lib/ads-placements';
import type { ReadResult } from '@/lib/server/read';

export async function NetworkReachPanel({
  businessId,
  campaign,
  reach,
  gate,
  locale,
}: {
  readonly businessId: string;
  readonly campaign: Pick<AdCampaign, 'id' | 'kind' | 'status'>;
  readonly reach: ReadResult<AdNetworkReach>;
  readonly gate: GateOutcome;
  readonly locale: string;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('ads.reach'), getFormatter()]);

  if (!reach.ok) {
    return (
      <Panel title={t('heading')} description={t('hint')}>
        <ReadNotice reason={reach.reason} />
      </Panel>
    );
  }
  const data = reach.data;
  const control = reachControlOf(data, campaign, gate);
  const when = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const rows = reachDayRows(data);

  return (
    <Panel title={t('heading')} description={t('hint')}>
      <div className="flex flex-col gap-4" data-testid="network-reach">
        <p className="text-sm" data-testid="reach-standing" data-opted-in={String(data.optedIn)}>
          {data.optedIn && data.optedInAt !== null
            ? t('optedInSince', { date: when(data.optedInAt) })
            : data.withdrawnAt !== null
              ? t('withdrawnOn', { date: when(data.withdrawnAt) })
              : t('notOptedIn')}
        </p>
        <p className="text-xs text-foreground-muted">{t('notBilled')}</p>

        {control === 'withdraw' || control === 'offer' ? (
          <div className="flex flex-col gap-2">
            {control === 'withdraw' ? (
              <p className="text-sm text-foreground-muted">
                {data.available ? t('withdrawHint') : t('withdrawSwitchedOff')}
              </p>
            ) : null}
            <ReachButton
              businessId={businessId}
              campaignId={campaign.id}
              move={control === 'offer' ? 'opt_in' : 'withdraw'}
              csrfField={<CsrfField />}
            />
          </div>
        ) : control === 'gated' ? (
          <AdsStartNotice businessId={businessId} outcome={gate} />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid={`reach-${control}`}>
            {t(`waits.${control}`)}
          </p>
        )}

        <section aria-labelledby="reach-networks" className="flex flex-col gap-2">
          <h3 id="reach-networks" className="type-label">
            {t('networks')}
          </h3>
          {data.networks.length === 0 ? (
            <EmptyNotice>{data.optedIn ? t('noNetworksYet') : t('noNetworks')}</EmptyNotice>
          ) : (
            <ul className="flex flex-col gap-1 text-sm" data-testid="reach-networks">
              {data.networks.map((network) => (
                <li
                  key={network.networkId}
                  className="flex flex-wrap items-center gap-2"
                  data-testid={`reach-network-${network.networkId}`}
                >
                  <span>{network.name}</span>
                  <Badge size="sm" data-status={network.status}>
                    {t(`syncStatuses.${network.status}`)}
                  </Badge>
                  {network.syncedAt === null ? null : (
                    <span className="text-xs text-foreground-muted">
                      {t('syncedAt', { date: when(network.syncedAt) })}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="reach-days" className="flex flex-col gap-2">
          <h3 id="reach-days" className="type-label">
            {t('days')}
          </h3>
          {rows.length === 0 ? (
            <EmptyNotice>{t('noDays')}</EmptyNotice>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm" data-testid="reach-days">
                <caption className="sr-only">
                  {t('daysCaption', { currency: data.currency })}
                </caption>
                <thead className="text-foreground-muted">
                  <tr>
                    <th scope="col" className="py-1 pr-3 font-normal">
                      {t('columns.day')}
                    </th>
                    <th scope="col" className="py-1 pr-3 font-normal">
                      {t('columns.network')}
                    </th>
                    <th scope="col" className="py-1 pr-3 text-right font-normal">
                      {t('columns.impressions')}
                    </th>
                    <th scope="col" className="py-1 pr-3 text-right font-normal">
                      {t('columns.clicks')}
                    </th>
                    <th scope="col" className="py-1 text-right font-normal">
                      {t('columns.spend')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={`${row.day}-${String(index)}`} className="border-t border-border">
                      <td className="py-1 pr-3 tabular-nums">{row.day}</td>
                      <td className="py-1 pr-3">{row.networkName ?? t('networkGone')}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">
                        {format.number(row.impressions)}
                      </td>
                      <td className="py-1 pr-3 text-right tabular-nums">
                        {format.number(row.clicks)}
                      </td>
                      <td className="py-1 text-right tabular-nums">
                        {formatMoney(row.spendMinor, data.currency, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </Panel>
  );
}
