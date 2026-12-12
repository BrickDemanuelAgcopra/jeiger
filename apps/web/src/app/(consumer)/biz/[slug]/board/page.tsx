/**
 * The venue's desk screen — TASK-289 (`BIZ-11`, `EVT-25`; PRD §12 q1498 (9)).
 *
 * After OpenCourt's kiosk screen (read 2026-12-12): one page a venue opens on
 * a TV or an old tablet at the desk, showing today's courts — what is free
 * from now on (with its price), what is booked, what the venue kept for
 * itself — and a QR code that takes a walk-in to the venue's page to book.
 * No sign-in: it reads only the public availability calendar, which names
 * nobody, so it says nothing a visitor to the listing could not see. The offer
 * is `?type=<venue type key>`; the page refreshes itself every minute.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { VenueDeskBoard } from '@/components/events/venue-desk-board';
import { loadBusinessPage } from '@/lib/server/business-page';
import { publicEnv } from '@/lib/server/env';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const [{ slug }, t] = await Promise.all([params, getTranslations('events.deskBoard')]);
  return {
    title: t('title'),
    alternates: { canonical: `/biz/${slug}/board` },
    robots: { index: false, follow: false },
  };
}

export default async function VenueDeskBoardPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ slug }, query, t] = await Promise.all([
    params,
    searchParams,
    getTranslations('events.deskBoard'),
  ]);
  const page = await loadBusinessPage(slug);
  const raw = query['type'];
  const venueTypeKey = typeof raw === 'string' && /^[a-z0-9_-]{1,60}$/u.test(raw) ? raw : null;
  if (venueTypeKey === null) {
    return (
      <section className="space-y-2">
        <h2 className="type-h2">{t('title')}</h2>
        <p className="text-sm" data-testid="desk-board-no-type">
          {t('noType')}
        </p>
      </section>
    );
  }
  const site = publicEnv().siteUrl.replace(/\/+$/u, '');
  return (
    <VenueDeskBoard
      businessId={page.business.id}
      venueTypeKey={venueTypeKey}
      name={page.business.name}
      bookUrl={`${site}/biz/${page.business.slug}`}
      timezone={page.business.timezone ?? 'UTC'}
    />
  );
}
