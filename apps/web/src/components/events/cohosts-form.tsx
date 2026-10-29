'use client';

/**
 * Co-hosts of a Meetup Event, on its edit page (TASK-171 · `EVT-14`; PRD §12
 * q1268, q1271).
 *
 * Everybody who may edit sees who co-hosts and who has not answered yet. The
 * creator (`manage`) also asks people — from the same picker as the guest list
 * (`useInviteeSearch`), so only people they know — takes somebody off, and,
 * while the invitations have not gone out, makes an accepted co-host the
 * creator. A co-host sees "Stop co-hosting" on their own row.
 *
 * Each decision mints its own `Idempotency-Key` when the form is drawn, so a
 * double-click asks once and a later visit is a new decision.
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input } from '@jeiger/ui';
import type { EventCohost, EventCohostList, InviteeSuggestion } from '@jeiger/contracts';

import {
  handOverToCohost,
  inviteCohost,
  leaveCohosting,
  removeCohost,
} from '@/actions/cohost.actions';
import type { ActionResult } from '@/actions/action-result';
import { EventFields } from '@/components/events/event-fields';
import { useInviteeSearch } from '@/components/events/use-invitee-search';
import { FormError } from '@/components/forms/form-parts';

type Action = (
  previous: ActionResult<null> | undefined,
  form: FormData,
) => Promise<ActionResult<null>>;

function useRefreshing(action: Action) {
  const router = useRouter();
  const [result, run, pending] = useActionState(action, undefined);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  return [result, run, pending] as const;
}

/** A key per drawn form: one decision, one key. */
function useDecisionKey(): string {
  const [key] = useState(() => crypto.randomUUID());
  return key;
}

export function CohostsForm({
  csrf,
  eventId,
  cohosts,
  invitees,
  handOverOpen,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly cohosts: EventCohostList;
  readonly invitees: readonly InviteeSuggestion[];
  /** The invitations have not gone out yet (the cost share is a Draft, q1271). */
  readonly handOverOpen: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.cohosts');
  const listed = new Set(cohosts.items.map((item) => item.userId));
  const full = cohosts.items.length >= cohosts.max;

  return (
    <div className="flex flex-col gap-4" data-testid="cohosts-form">
      {cohosts.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('listLabel')}>
          {cohosts.items.map((cohost) => (
            <CohostRow
              key={cohost.userId}
              csrf={csrf}
              eventId={eventId}
              cohost={cohost}
              manage={cohosts.manage}
              mine={cohost.self}
              handOverOpen={handOverOpen}
            />
          ))}
        </ul>
      )}
      {cohosts.manage ? (
        full ? (
          <p className="text-sm text-foreground-muted">{t('full', { max: cohosts.max })}</p>
        ) : (
          <CohostPicker
            csrf={csrf}
            eventId={eventId}
            initial={invitees.filter((person) => !listed.has(person.userId))}
            listed={listed}
          />
        )
      ) : null}
    </div>
  );
}

function CohostRow({
  csrf,
  eventId,
  cohost,
  manage,
  mine,
  handOverOpen,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly cohost: EventCohost;
  readonly manage: boolean;
  readonly mine: boolean;
  readonly handOverOpen: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.cohosts');
  const [removed, remove, removing] = useRefreshing(removeCohost);
  const [left, leave, leaving] = useRefreshing(leaveCohosting);
  const [handed, handOver, handing] = useRefreshing(handOverToCohost);
  const handOverKey = useDecisionKey();

  return (
    <li className="flex flex-col gap-2 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-2">
          <span className="text-sm font-semibold">{cohost.displayName}</span>
          <Badge size="sm" tone={cohost.status === 'accepted' ? 'success' : 'neutral'}>
            {t(`status.${cohost.status}`)}
          </Badge>
        </span>
        <span className="flex flex-wrap gap-2">
          {manage && cohost.status === 'accepted' && handOverOpen ? (
            <form action={handOver}>
              <EventFields csrf={csrf} eventId={eventId} />
              <input type="hidden" name="userId" value={cohost.userId} />
              <input type="hidden" name="idempotencyKey" value={handOverKey} />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                loading={handing}
                aria-label={t('handOver', { name: cohost.displayName })}
              >
                {t('handOverShort')}
              </Button>
            </form>
          ) : null}
          {manage ? (
            <form action={remove}>
              <EventFields csrf={csrf} eventId={eventId} />
              <input type="hidden" name="userId" value={cohost.userId} />
              <Button
                type="submit"
                size="sm"
                variant="ghost"
                loading={removing}
                aria-label={
                  cohost.status === 'pending'
                    ? t('withdraw', { name: cohost.displayName })
                    : t('remove', { name: cohost.displayName })
                }
              >
                {cohost.status === 'pending' ? t('withdrawShort') : t('removeShort')}
              </Button>
            </form>
          ) : null}
          {mine && cohost.status === 'accepted' ? (
            <form action={leave}>
              <EventFields csrf={csrf} eventId={eventId} />
              <Button type="submit" size="sm" variant="ghost" loading={leaving}>
                {t('leave')}
              </Button>
            </form>
          ) : null}
        </span>
      </div>
      <FormError result={removed} />
      <FormError result={left} />
      <FormError result={handed} />
    </li>
  );
}

function CohostPicker({
  csrf,
  eventId,
  initial,
  listed,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly initial: readonly InviteeSuggestion[];
  readonly listed: ReadonlySet<string>;
}): React.JSX.Element {
  const t = useTranslations('events.cohosts');
  const searchId = useId();
  const search = useInviteeSearch(eventId, initial);
  const [invited, invite, inviting] = useRefreshing(inviteCohost);
  const key = useDecisionKey();
  const people = search.people.filter((person) => !listed.has(person.userId));

  // Asked: back to the first page, so the box does not go on to say "nobody by
  // that name" about the person who is now on the list above it.
  const { type } = search;
  useEffect(() => {
    if (invited?.ok === true) type('');
  }, [invited, type]);

  return (
    <section
      aria-labelledby={`${searchId}-heading`}
      className="flex flex-col gap-3 rounded-md border border-border p-3"
      data-testid="cohost-picker"
    >
      <h3 id={`${searchId}-heading`} className="type-label">
        {t('pickerHeading')}
      </h3>
      <Input
        id={searchId}
        label={t('pickerSearchLabel')}
        type="search"
        value={search.query}
        maxLength={100}
        autoComplete="off"
        onChange={(event) => search.type(event.target.value)}
      />
      <FormError result={invited} />
      <output className="sr-only" aria-live="polite">
        {search.searching ? t('pickerSearching') : ''}
      </output>
      {people.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          {search.searching
            ? t('pickerSearching')
            : search.searched
              ? t('pickerNoMatch')
              : t('pickerEmpty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('pickerListLabel')}>
          {people.map((person) => (
            <li
              key={person.userId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <span className="text-sm font-semibold">{person.displayName}</span>
              <form action={invite}>
                <EventFields csrf={csrf} eventId={eventId} />
                <input type="hidden" name="userId" value={person.userId} />
                <input type="hidden" name="idempotencyKey" value={`${key}:${person.userId}`} />
                <Button
                  type="submit"
                  size="sm"
                  loading={inviting}
                  aria-label={t('ask', { name: person.displayName })}
                >
                  {t('askShort')}
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
