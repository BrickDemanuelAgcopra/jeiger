/**
 * A group's or a Pro Network's broadcasts and their figures (`NOT-1`; P88d,
 * the network's P100i; feature map §32).
 *
 * Every number is the API's, recomputed from rows (`BroadcastTrackingSchema`):
 * targeted, notified, in-app delivered and read, opened. Email and push
 * delivery are not broken out per campaign (ADR-112 §5), so no column claims
 * either. The web app's event list is the same table in its own component
 * library; the two apps share `@jeiger/ui` and nothing above it.
 */

import { getTranslations } from 'next-intl/server';
import type { BroadcastView } from '@jeiger/contracts';

import { EmptyNotice, TableScroll } from '@/components/panel';
import { broadcastMessages, type ConsoleBroadcastSubjectType } from '@/lib/broadcast-form';

export async function BroadcastCampaigns({
  subjectType,
  items,
  locale,
  highlight,
}: {
  /** Whose broadcasts — the copy is the subject's own namespace. */
  readonly subjectType: ConsoleBroadcastSubjectType;
  readonly items: readonly BroadcastView[];
  readonly locale: string;
  readonly highlight?: string | undefined;
}): Promise<React.JSX.Element> {
  const t = await getTranslations(`${broadcastMessages(subjectType)}.campaigns`);
  if (items.length === 0) return <EmptyNotice>{t('empty')}</EmptyNotice>;
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="space-y-2">
      <TableScroll>
        <table className="w-full text-left text-sm" data-testid="broadcast-campaigns">
          <caption className="sr-only">{t('caption')}</caption>
          <thead className="text-xs text-foreground-muted">
            <tr>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t('broadcast')}
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t('audience')}
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t('status')}
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                {t('targeted')}
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                {t('notified')}
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                {t('inbox')}
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                {t('opened')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {items.map((item) => (
              <tr
                key={item.id}
                data-testid="broadcast-campaign"
                data-broadcast-id={item.id}
                className={item.id === highlight ? 'bg-surface-muted' : undefined}
              >
                <td className="py-2 pr-3">
                  <span className="font-medium">{item.title}</span>
                  <span className="block text-xs text-foreground-muted">
                    {when.format(new Date(item.createdAt))}
                  </span>
                </td>
                <td className="py-2 pr-3">{t(`audienceName.${item.audience}`)}</td>
                <td className="py-2 pr-3" data-testid="broadcast-campaign-status">
                  {t(`statusName.${item.status}`)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">{item.tracking.targeted}</td>
                <td
                  className="py-2 pr-3 text-right tabular-nums"
                  data-testid="broadcast-campaign-notified"
                >
                  {item.tracking.notified}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">
                  {t('inboxFigure', {
                    read: item.tracking.inboxRead,
                    delivered: item.tracking.inboxDelivered,
                  })}
                </td>
                <td
                  className="py-2 text-right tabular-nums"
                  data-testid="broadcast-campaign-opened"
                >
                  {item.tracking.opened}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="text-xs text-foreground-muted">{t('figuresNote')}</p>
    </div>
  );
}
