/**
 * A subject's broadcasts and their figures (`NOT-1`; P88d; feature map §32
 * "campaign tracking" as P88a built it).
 *
 * Every figure is the API's, recomputed from rows (`BroadcastTrackingSchema`):
 * targeted, notified, in-app delivered and read, and opened. Email and push
 * delivery are not broken out per campaign (ADR-112 §5), so no column pretends
 * to be either — the note under the table says what "notified" counts.
 *
 * Not gated: switching broadcasts off must not hide what was already sent.
 * Shared by nothing but the event page in this app; the dashboard's twin is
 * `apps/business`'s, which carries its own copy because the two apps share no
 * component library beyond `@jeiger/ui`.
 */

import { getTranslations } from 'next-intl/server';
import type { BroadcastView } from '@jeiger/contracts';

export async function CampaignList({
  items,
  locale,
  highlight,
}: {
  readonly items: readonly BroadcastView[];
  readonly locale: string;
  /** The broadcast just sent, marked so the organizer finds it. */
  readonly highlight?: string | undefined;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('broadcasts.campaigns');
  if (items.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="broadcast-campaigns-empty">
        {t('empty')}
      </p>
    );
  }
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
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
      </div>
      <p className="text-xs text-foreground-muted">{t('figuresNote')}</p>
    </div>
  );
}
