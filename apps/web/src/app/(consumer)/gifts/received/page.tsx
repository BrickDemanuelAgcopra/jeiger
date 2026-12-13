/**
 * `/gifts/received` — gifts sent to you (P76 · TASK-076b · `HOME-5`, `COL-2`).
 * The list never carries a code; each gift's page issues one.
 */

import type { Metadata } from 'next';
import { giftItemName } from '@jeiger/contracts';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { receivedGifts } from '@/lib/server/gifts';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('gifts.received');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ReceivedGiftsPage(): Promise<React.JSX.Element> {
  const [t, tStatus, gifts] = await Promise.all([
    getTranslations('gifts.received'),
    getTranslations('gifts.status'),
    receivedGifts(),
  ]);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="type-h1">{t('title')}</h1>
        <Link
          href="/gifts/sent"
          className="type-body-sm text-link underline-offset-2 hover:underline"
        >
          {t('toSent')}
        </Link>
      </div>
      {gifts.length === 0 ? (
        <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="received-gifts">
          {gifts.map((gift) => (
            <li key={gift.id} className={glassPanel('p-4')}>
              <Link
                href={`/gifts/received/${gift.id}`}
                className="flex flex-wrap items-baseline justify-between gap-2"
              >
                <span className="font-semibold">{giftItemName(gift)}</span>
                <Badge>{tStatus(gift.status)}</Badge>
              </Link>
              <p className="type-body-sm text-foreground-muted">
                {t('from', {
                  sender: gift.senderName ?? t('someone'),
                  business: gift.businessName,
                })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
