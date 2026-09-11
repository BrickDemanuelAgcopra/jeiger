/**
 * `/notifications` — the in-app inbox (`NOT-1`, feature map §32).
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { InboxList } from '@/components/notifications/inbox-list';
import { csrfToken } from '@/lib/server/csrf';
import { inbox } from '@/lib/server/notifications';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('notifications');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function NotificationsPage(): Promise<React.JSX.Element> {
  const [t, signedIn, page, csrf] = await Promise.all([
    getTranslations('notifications'),
    hasSessionCookie(),
    inbox(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/notifications')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="type-h1">{t('title')}</h1>
      <InboxList initial={page.items} unread={page.unread} csrf={csrf} />
    </div>
  );
}
