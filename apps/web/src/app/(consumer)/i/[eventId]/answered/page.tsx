/**
 * `/i/:eventId/answered` — where a link answer lands (P53 · `CS-5`).
 *
 * The answer spent the link, so the invitation page would now say "already
 * answered"; this page says what was done instead. It reads **nothing**: its
 * query is the answer and the event's state the API returned, both checked
 * against their closed lists, and it carries no token — so it is safe to
 * reload, bookmark or share, and shows nobody anything they did not just do.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';
import { EVENT_STATE_LABELS } from '@jeiger/contracts';

import { isEventState, isInvitationAction } from '@/lib/invitation-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invitations');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function InvitationAnsweredPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t] = await Promise.all([searchParams, getTranslations('invitations.answered')]);
  const answer = query['answer'];
  const state = query['state'];
  if (!isInvitationAction(answer) || !isEventState(state)) notFound();

  return (
    <div className="flex max-w-xl flex-col gap-4" data-testid="invitation-answered">
      <output className="contents">
        <h1 className="type-h1">{t(`${answer}.heading`)}</h1>
        <p className="text-sm">{t(`${answer}.body`)}</p>
      </output>
      <p className="flex items-center gap-2 text-sm">
        {t('state')}
        <Badge state={state} data-testid="invitation-state">
          {EVENT_STATE_LABELS[state]}
        </Badge>
      </p>
      <Button asChild variant="secondary" className="self-start">
        <Link href="/">{t('backToFeed')}</Link>
      </Button>
    </div>
  );
}
