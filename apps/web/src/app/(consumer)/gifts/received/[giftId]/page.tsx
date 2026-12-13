/**
 * `/gifts/received/:giftId` — one gift sent to you, and "Show code"
 * (P76 · TASK-076b · `HOME-5`; ADR-084 §3). The deep link every gift push and
 * inbox row carries: they never carry the code, this page issues one.
 *
 * Signed-in only (the proxy's default), `noindex`, `no-referrer`, and read
 * through the API's recipient check — a gift that is not yours is the same
 * "not found" as one that does not exist.
 */

import type { Metadata } from 'next';
import { giftItemName } from '@jeiger/contracts';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { RevealCode } from '@/components/gifts/reveal-code';
import { csrfToken } from '@/lib/server/csrf';
import { receivedGift } from '@/lib/server/gifts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('gifts.received');
  return {
    title: t('title'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function ReceivedGiftPage({
  params,
}: {
  readonly params: Promise<{ giftId: string }>;
}): Promise<React.JSX.Element> {
  const { giftId } = await params;
  const [t, tStatus, format, gift, csrf] = await Promise.all([
    getTranslations('gifts.received'),
    getTranslations('gifts.status'),
    getFormatter(),
    receivedGift(giftId),
    csrfToken(),
  ]);

  if (gift === null) {
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <h1 className="type-h1">{t('title')}</h1>
        <output className="block type-body-sm text-foreground-muted">{t('notFound')}</output>
        <Link href="/gifts/received" className="type-body-sm text-link">
          {t('back')}
        </Link>
      </div>
    );
  }

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{giftItemName(gift)}</h1>
        <p className="type-body-sm text-foreground-muted">
          {t('from', { sender: gift.senderName ?? t('someone'), business: gift.businessName })}
        </p>
        <div>
          <Badge data-testid="gift-status">{tStatus(gift.status)}</Badge>
        </div>
      </div>
      {gift.status === 'active' ? (
        <>
          {gift.expiresAt === null ? null : (
            <p className="type-body-sm">
              {t('expiresOn', {
                date: format.dateTime(new Date(gift.expiresAt), { dateStyle: 'long' }),
              })}
            </p>
          )}
          <RevealCode csrf={csrf} giftId={gift.id} />
        </>
      ) : (
        <p className="type-body-sm text-foreground-muted">{t(`closed.${gift.status}`)}</p>
      )}
      <Link href="/gifts/received" className="type-body-sm text-link">
        {t('back')}
      </Link>
    </div>
  );
}
