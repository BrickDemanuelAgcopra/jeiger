/**
 * `/games/shop/gift/:itemId` — buy a cosmetic for somebody else (P102c ·
 * TASK-102c · `RPS-8`; PDD §9.4 "non-transferable except cosmetic gifting").
 *
 * The one transfer there is, and it is not coins: the sender's coins buy the
 * recipient the item (`POST /me/virtual-goods/gifts`). **Who** can be chosen
 * is this person's friends (PRD §12 q1022): `RecipientUserId` is an account
 * id, the friends list is the one list of people both clients already read
 * with ids and names, and a friendship is mutual by construction. Friends are
 * `friends_enabled`'s (§19), so where that flag is off the page says gifting
 * needs friends rather than offering a box to paste an id into.
 *
 * Whether the recipient may receive it — the flag, the age gate, a block
 * either way — is the API's answer, and every one of those is the same
 * `recipient_ineligible` (PRD §12 q1018), so the sender learns nothing about
 * a person's age or blocks; the page words it the same way.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { shopEntryOf } from '@jeiger/contracts';

import { GiftItemForm, type GiftRecipient } from '@/components/virtual-goods/economy-forms';
import { EconomyNotice, EligibilityNotice } from '@/components/virtual-goods/economy-notice';
import { ItemPreview } from '@/components/virtual-goods/item-preview';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused } from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';
import { friends, peopleIn } from '@/lib/server/social';
import { myVirtualGoods } from '@/lib/server/virtual-goods';
import { giftPath, SHOP_PATH } from '@/lib/virtual-goods-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('virtualGoods');
  return { title: t('gift.title'), robots: { index: false, follow: false } };
}

export default async function GiftPage({
  params,
}: {
  readonly params: Promise<{ itemId: string }>;
}): Promise<React.JSX.Element> {
  const [{ itemId }, t, signedIn, csrf, view, accepted] = await Promise.all([
    params,
    getTranslations('virtualGoods'),
    hasSessionCookie(),
    csrfToken(),
    myVirtualGoods(),
    friends(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(giftPath(itemId))}`);

  const back = (
    <Link href={SHOP_PATH} className="text-sm underline underline-offset-2">
      {t('nav.shop')}
    </Link>
  );
  const frame = (children: React.ReactNode) => (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="type-h1">{t('gift.title')}</h1>
      {children}
      {back}
    </div>
  );

  if (view === null || isRefused(view)) return frame(<EconomyNotice refused={view} />);
  const item = view.catalogue.find((entry) => entry.id === itemId);
  if (item === undefined) {
    return frame(
      <p className="type-body-sm text-foreground-muted" data-testid="gift-unknown">
        {t('gift.unknown')}
      </p>,
    );
  }
  const entry = shopEntryOf(view, item);

  let body: React.ReactNode;
  if (!view.eligibility.allowed) {
    body = <EligibilityNotice reason={view.eligibility.reason} />;
  } else if (!entry.giftable) {
    body = (
      <p className="type-body-sm text-foreground-muted" data-testid="gift-not-giftable">
        {t('gift.notGiftable')}
      </p>
    );
  } else if (accepted.kind === 'unavailable') {
    body = (
      <p className="type-body-sm text-foreground-muted" data-testid="gift-no-friends-surface">
        {t('gift.friendsOff')}
      </p>
    );
  } else if (accepted.items.length === 0) {
    body = (
      <p className="type-body-sm text-foreground-muted" data-testid="gift-no-friends">
        {t('gift.noFriends')}{' '}
        <Link href="/friends" className="underline underline-offset-2">
          {t('gift.findFriends')}
        </Link>
      </p>
    );
  } else {
    const people = await peopleIn(accepted.items.map((row) => row.userId));
    const recipients: GiftRecipient[] = accepted.items.map((row) => ({
      userId: row.userId,
      name: people.get(row.userId)?.displayName?.trim() || t('gift.unnamed'),
    }));
    const price = item.priceCoins ?? 0;
    body = (
      <>
        <p className="text-sm" data-testid="coin-balance">
          {t('balance', { coins: view.coins.balance })}
        </p>
        {price > view.coins.balance ? (
          <p className="text-sm text-foreground-muted" data-testid="gift-short">
            {t('shop.short')}
          </p>
        ) : (
          <GiftItemForm
            itemId={item.id}
            recipients={recipients}
            csrf={csrf}
            label={t('gift.send', { name: item.name, coins: price })}
          />
        )}
        <p className="text-xs text-foreground-subtle">{t('gift.rule')}</p>
      </>
    );
  }

  return frame(
    <>
      <div className={glassPanel('flex items-start justify-between gap-3 p-4')}>
        <div className="flex flex-col gap-1">
          <h2 className="type-h3">{item.name}</h2>
          {item.priceCoins === null ? null : (
            <p className="text-sm">{t('status.price', { coins: item.priceCoins })}</p>
          )}
        </div>
        <ItemPreview item={item} />
      </div>
      {body}
    </>,
  );
}
