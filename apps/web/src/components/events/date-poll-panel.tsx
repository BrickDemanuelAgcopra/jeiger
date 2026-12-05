'use client';

/**
 * A party's date poll on its event page — TASK-260 (`EVT-24`, PRD §12 q1486,
 * after Partiful's "Poll your guests"). The invited tick every date they can
 * make; the host sees the counts and picks one, which becomes the start. The
 * server decides who may do which (`mayVote`, `mayPick`).
 */

import { useEffect, useId } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge, Button } from '@jeiger/ui';
import type { DatePollView } from '@jeiger/contracts';

import { pickDatePoll, voteDatePoll } from '@/actions/event.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { glassPanel } from '@/components/events/panels';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export function DatePollPanel({
  csrf,
  poll,
  timeZone,
}: {
  readonly csrf: string;
  readonly poll: DatePollView;
  readonly timeZone: string;
}): React.JSX.Element {
  const t = useTranslations('events.datePoll');
  const format = useFormatter();
  const router = useRouter();
  const idBase = useId();
  const vote = useKeptForm(voteDatePoll);
  useEffect(() => {
    if (vote.result?.ok === true) router.refresh();
  }, [vote.result, router]);
  const when = (iso: string): string =>
    format.dateTime(new Date(iso), { dateStyle: 'full', timeStyle: 'short', timeZone });

  return (
    <section aria-labelledby="date-poll-heading" className={glassPanel()} data-testid="date-poll">
      <h2 id="date-poll-heading" className="type-h3">
        {t('heading')}
      </h2>
      {poll.picked === null ? (
        <p className="type-caption text-foreground-muted">{t('hint')}</p>
      ) : null}
      <form {...vote.formProps} aria-label={t('heading')} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="eventId" value={poll.eventId} />
        <EventFormError result={vote.result} />
        {poll.options.map((option, index) => (
          <div key={option.startsAt} className="flex flex-wrap items-center gap-3 text-sm">
            {poll.mayVote ? (
              <input
                id={`${idBase}-${String(index)}`}
                type="checkbox"
                name="option"
                value={String(index)}
                defaultChecked={option.mine}
                className="size-4 accent-brand"
              />
            ) : null}
            <label htmlFor={`${idBase}-${String(index)}`} className="font-medium">
              {when(option.startsAt)}
            </label>
            <Badge size="sm">{t('votes', { count: option.votes })}</Badge>
            {poll.picked === index ? (
              <Badge size="sm" tone="success">
                {t('picked')}
              </Badge>
            ) : null}
          </div>
        ))}
        {poll.mayVote ? (
          <Button type="submit" size="sm" loading={vote.pending} className="self-start">
            {t('save')}
          </Button>
        ) : null}
      </form>
      {poll.mayPick ? (
        <div className="flex flex-wrap gap-2">
          {poll.options.map((option, index) => (
            <PickButton
              key={option.startsAt}
              csrf={csrf}
              eventId={poll.eventId}
              option={index}
              label={`${t('pick')}: ${when(option.startsAt)}`}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function PickButton({
  csrf,
  eventId,
  option,
  label,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly option: number;
  readonly label: string;
}): React.JSX.Element {
  const router = useRouter();
  const { result, pending, formProps } = useKeptForm(pickDatePoll);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  return (
    <form {...formProps}>
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="option" value={String(option)} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        {label}
      </Button>
      {result?.ok === false ? (
        <span role="alert" className="type-caption text-danger">
          {result.message}
        </span>
      ) : null}
    </form>
  );
}
