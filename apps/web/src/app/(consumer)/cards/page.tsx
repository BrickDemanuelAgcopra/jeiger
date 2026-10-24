/**
 * `/cards` — your greeting cards, and a new one (TASK-176 · `EVT-17`; PRD §12
 * q1285). Closed — the flag off, or no `greeting_card.create` — the page says
 * so and offers no composer; the cards already made stay listed.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { GreetingCardForm } from '@/components/cards/greeting-card-form';
import { csrfToken } from '@/lib/server/csrf';
import { myGreetingCards } from '@/lib/server/greeting-cards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('cards');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function GreetingCardsPage(): Promise<React.JSX.Element> {
  const [t, list, csrf] = await Promise.all([
    getTranslations('cards'),
    myGreetingCards(),
    csrfToken(),
  ]);
  if (list === null) notFound();

  return (
    <article className="flex flex-col gap-8" aria-labelledby="cards-title">
      <header className="flex flex-col gap-1">
        <h1 id="cards-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">{t('intro')}</p>
      </header>

      {list.items.length === 0 ? null : (
        <ul
          className="flex flex-col gap-2"
          aria-label={t('listLabel')}
          data-testid="greeting-card-list"
        >
          {list.items.map((card) => (
            <li
              key={card.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <Link
                href={`/cards/${card.id}`}
                className="min-w-0 truncate underline underline-offset-4"
              >
                {card.toName === null ? card.message.slice(0, 60) : t('to', { name: card.toName })}
              </Link>
              <Badge size="sm">{t(`status.${card.status}`)}</Badge>
            </li>
          ))}
        </ul>
      )}

      {list.open && list.items.length < list.max ? (
        <section className="flex flex-col gap-3" aria-labelledby="new-card">
          <h2 id="new-card" className="type-h2">
            {t('newHeading')}
          </h2>
          <GreetingCardForm csrf={csrf} card={null} messageMax={list.messageMax} />
        </section>
      ) : (
        <p className="text-sm" data-testid="greeting-cards-closed">
          {list.open ? t('full', { max: list.max }) : t('closed')}
        </p>
      )}
    </article>
  );
}
