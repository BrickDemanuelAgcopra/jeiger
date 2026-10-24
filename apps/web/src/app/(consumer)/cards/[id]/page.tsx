/**
 * `/cards/:id` — edit, share, withdraw or delete one of your greeting cards
 * (TASK-176 · `EVT-17`; PRD §12 q1285).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { GreetingCardForm } from '@/components/cards/greeting-card-form';
import { GreetingCardShare } from '@/components/cards/greeting-card-share';
import { csrfToken } from '@/lib/server/csrf';
import { greetingCard, myGreetingCards } from '@/lib/server/greeting-cards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('cards');
  return { title: t('editTitle'), robots: { index: false, follow: false } };
}

export default async function GreetingCardPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  const [t, card, list, csrf] = await Promise.all([
    getTranslations('cards'),
    greetingCard(id),
    myGreetingCards(),
    csrfToken(),
  ]);
  if (card === null || list === null) notFound();

  return (
    <article className="flex flex-col gap-8" aria-labelledby="card-title">
      <header className="flex flex-col gap-1">
        <p className="text-sm">
          <Link href="/cards" className="underline underline-offset-4">
            {t('back')}
          </Link>
        </p>
        <h1 id="card-title" className="type-h1">
          {t('editTitle')}
        </h1>
      </header>
      <GreetingCardShare csrf={csrf} cardId={card.id} status={card.status} />
      <GreetingCardForm key={card.updatedAt} csrf={csrf} card={card} messageMax={list.messageMax} />
    </article>
  );
}
