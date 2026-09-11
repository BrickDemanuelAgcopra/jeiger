/**
 * `/messages/:conversationId` — where `BIZ-5`'s Message button lands.
 *
 * ## A placeholder, like `/events/new`, and for the same reason
 *
 * The thread view is `INB-1`/`SOC-1`'s and belongs to P30. What P29 owns is the
 * Message button and `POST /conversations`, which opens a `user_business`
 * thread with its first message attached — so the message really has been sent
 * and the person needs to land somewhere that says so.
 *
 * It reads the conversation's header (`GET /conversations/:id`), which is a real
 * read and proves the thread exists, and leaves the messages to P30.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { apiFetch } from '@/lib/server/api-client';
import { accessToken, hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('messages');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

interface ConversationHeader {
  readonly id: string;
  readonly kind: string;
  readonly title: string | null;
}

export default async function ConversationPage({
  params,
}: {
  readonly params: Promise<{ conversationId: string }>;
}): Promise<React.JSX.Element> {
  const [{ conversationId }, t, signedIn] = await Promise.all([
    params,
    getTranslations('messages'),
    hasSessionCookie(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent(`/messages/${conversationId}`)}`);
  }

  const token = await accessToken();
  let conversation: ConversationHeader;

  try {
    conversation = await apiFetch<ConversationHeader>({
      path: `/conversations/${conversationId}`,
      accessToken: token,
    });
  } catch {
    // A thread that is not this account's answers 404 on the API, and so does
    // this page — never 403, which would confirm it exists.
    notFound();
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-heading-lg">{conversation.title ?? t('heading')}</h1>
      <p className="text-sm text-foreground-muted" data-testid="thread-sent">
        {t('sent')}
      </p>
      <section className="rounded-lg border border-dashed border-border p-6">
        <h2 className="text-heading-sm">{t('comingSoon')}</h2>
        <p className="text-sm text-foreground-muted">{t('comingSoonDetail')}</p>
      </section>
      <Button asChild variant="secondary" className="self-start">
        <Link href="/">{t('backToFeed')}</Link>
      </Button>
    </div>
  );
}
