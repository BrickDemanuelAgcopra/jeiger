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
import { Badge, Button, cn, Icon, type IconName } from '@jeiger/ui';
import { EVENT_STATE_LABELS, type InvitationAction } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { isEventState, isInvitationAction } from '@/lib/invitation-form';

/** The kit's outcome icons and tints (`InvitationOutcome`'s table). */
const OUTCOME: Record<InvitationAction, { icon: IconName; wrapper: string }> = {
  approve: { icon: 'check', wrapper: 'bg-success-soft text-success' },
  counter: { icon: 'repeat', wrapper: 'bg-uv-soft text-uv' },
  reject: { icon: 'x', wrapper: 'bg-danger-soft text-danger' },
};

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

  const outcome = OUTCOME[answer];

  // TASK-117s PR-2: the kit's `InvitationOutcome` look — a centred hero panel
  // with the answer's icon — drawn here because the kit's component carries
  // fixed English headings and its own state mapping, and this page has both
  // in the visitor's language from the answer.
  return (
    <div
      className={glassPanel({
        hero: true,
        className: 'mx-auto w-full max-w-xl items-center gap-4 p-7 text-center sm:p-7',
      })}
      data-testid="invitation-answered"
    >
      <span
        aria-hidden="true"
        className={cn('grid size-16 place-items-center rounded-full', outcome.wrapper)}
      >
        <Icon name={outcome.icon} className="size-7" />
      </span>
      <output className="contents">
        <h1 className="type-h1">{t(`${answer}.heading`)}</h1>
        <p className="text-sm text-pretty">{t(`${answer}.body`)}</p>
      </output>
      <p className="flex items-center gap-2 text-sm">
        {t('state')}
        <Badge state={state} data-testid="invitation-state">
          {EVENT_STATE_LABELS[state]}
        </Badge>
      </p>
      <Button asChild variant="secondary">
        <Link href="/">{t('backToFeed')}</Link>
      </Button>
    </div>
  );
}
