/**
 * `/c?t=…` — a shared greeting card (TASK-176 · `EVT-17`; PRD §12 q1285).
 *
 * View-only, for anybody holding the link. The card is read with **no
 * session** (`sharedGreetingCard`), and nothing about the visit is recorded —
 * no count, no time, no viewer. The page is `noindex`, sends no referrer and
 * declares no link preview: a card is between its sender and its recipient.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { GreetingCardView } from '@/components/cards/greeting-card-view';
import { sharedGreetingCard } from '@/lib/server/greeting-cards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('cards');
  return {
    title: t('sharedTitle'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function SharedGreetingCardPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t] = await Promise.all([searchParams, getTranslations('cards')]);
  const token = typeof query['t'] === 'string' ? query['t'] : '';
  const card = await sharedGreetingCard(token);

  return (
    <article className="mx-auto flex max-w-2xl flex-col gap-6" aria-label={t('sharedTitle')}>
      {card === null ? (
        <div className="flex flex-col gap-2" data-testid="greeting-card-gone">
          <h1 className="type-h1">{t('goneHeading')}</h1>
          <p className="text-sm">{t('goneBody')}</p>
        </div>
      ) : (
        <>
          <h1 className="sr-only">{t('sharedTitle')}</h1>
          <GreetingCardView
            card={card}
            labels={{
              to: (name) => t('to', { name }),
              from: (name) => t('from', { name }),
            }}
          />
        </>
      )}
      <p className="text-sm">
        <Link href="/cards" className="underline underline-offset-4">
          {t('makeYourOwn')}
        </Link>
      </p>
    </article>
  );
}
