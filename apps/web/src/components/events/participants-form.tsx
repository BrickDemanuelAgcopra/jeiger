'use client';

/**
 * `EVT-6`: "Participant list with names, emails, phone numbers; non-members
 * invitable; admin max participants and anti-spam" (P52, feature map §11
 * "Enter").
 *
 * One row per person, added and removed one at a time — each is its own
 * `POST`/`DELETE`, because the API's cap, per-day anti-spam counter and
 * duplicate check are per add, and a batch would fail as a whole for one bad
 * address. A Date Event is two people (`CS-2`), so its list stops at one
 * invitee. Nothing is sent from here: invitations go at "Send invitations".
 *
 * The add form dispatches from `onSubmit` ({@link useKeptForm}): a refused add
 * — a phone number not in international format, an address already on the
 * list — keeps the name, email and phone as typed, with the reason beside the
 * box it is about (TASK-130). Only a successful add empties the row.
 *
 * The phone box has a country picker beside it (TASK-133, PRD §12 q1236),
 * starting on the default `lib/server/phone-countries.ts` chooses (the host's
 * last pick first) and always shown, so `0917 123 4567` with
 * the Philippines is sent as `+639171234567`. The list is built on the server;
 * the number is parsed by the action, never in the browser.
 *
 * **People on JEIGER come first** (TASK-170 · `EVT-11`, PRD §12 q1266): while
 * `event_invitee_picker` is open the form offers accepted friends, past guests
 * and members of the organizer's groups (`GET …/invitee-suggestions`, searched
 * as it is typed through `/api/events/:id/invitee-suggestions`), and **Invite**
 * adds the account by its `userId` — so the person answers in the app, where
 * `/events/:id/invitation` finds them. The typed row stays for anybody outside
 * JEIGER.
 */

import { useActionState, useEffect, useId, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import {
  type EventParticipant,
  type InviteeSuggestion,
  type InviteeSuggestionList,
} from '@jeiger/contracts';

import { addParticipant, removeParticipant } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { useInviteeSearch } from '@/components/events/use-invitee-search';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import type { PhoneCountryDefault } from '@/lib/participant-form';

export interface ParticipantsFormProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly participants: readonly EventParticipant[];
  readonly cap: number;
  readonly isDate: boolean;
  readonly locked: boolean;
  /** The event is still a Draft: nobody has been invited yet (prod walk, 2026-11-23). */
  readonly draft?: boolean;
  /** TASK-133. Every country the phone box can read, named for the viewer. */
  readonly phoneCountries: readonly { readonly value: string; readonly label: string }[];
  /** Where the picker starts, and which step of the default chose it (`lib/server/phone-countries.ts`). */
  readonly phoneDefault: PhoneCountryDefault | undefined;
  /** TASK-170. The first page of JEIGER people to invite; `open: false` draws no picker. */
  readonly invitees: InviteeSuggestionList;
}

export function ParticipantsForm({
  csrf,
  eventId,
  participants,
  cap,
  isDate,
  locked,
  phoneCountries,
  phoneDefault,
  invitees,
  draft = false,
}: ParticipantsFormProps): React.JSX.Element {
  const t = useTranslations('events.participants');
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const { result: added, pending: adding, formProps: addForm } = useKeptForm(addParticipant);
  const [removed, removeAction, removing] = useActionState(removeParticipant, undefined);

  useEffect(() => {
    if (added?.ok === true) {
      form.current?.reset();
      router.refresh();
    }
  }, [added, router]);
  useEffect(() => {
    if (removed?.ok === true) router.refresh();
  }, [removed, router]);

  const full = participants.length >= cap;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-foreground-muted">
        {isDate ? t('dateCap') : t('cap', { max: cap })}
      </p>
      <FormError result={removed} />
      {participants.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('listLabel')}>
          {participants.map((participant) => (
            <li
              key={participant.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <span className="flex flex-col">
                <span className="text-sm font-semibold">{participant.name}</span>
                <span className="text-xs text-foreground-muted">
                  {[participant.email, participant.phone].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <Badge size="sm">
                  {t(
                    draft && participant.status === 'Invited'
                      ? 'status.notSent'
                      : `status.${participant.status}`,
                  )}
                </Badge>
                {locked ? null : (
                  <form action={removeAction}>
                    <EventFields csrf={csrf} eventId={eventId} />
                    <input type="hidden" name="participantId" value={participant.id} />
                    <Button
                      type="submit"
                      variant="secondary"
                      size="sm"
                      loading={removing}
                      aria-label={t('remove', { name: participant.name })}
                    >
                      {t('removeShort')}
                    </Button>
                  </form>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {locked || full || !invitees.open ? null : (
        <InviteePicker csrf={csrf} eventId={eventId} initial={invitees.items} />
      )}

      {locked || full ? null : (
        <form
          ref={form}
          {...addForm}
          aria-label={t('addLabel')}
          className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2"
        >
          {invitees.open ? (
            <div className="flex flex-col gap-1 sm:col-span-2">
              <h3 className="type-label">{t('typedHeading')}</h3>
              <p className="text-xs text-foreground-muted">{t('typedHint')}</p>
            </div>
          ) : null}
          <EventFields csrf={csrf} eventId={eventId} />
          <Input
            label={t('nameLabel')}
            name="name"
            required
            maxLength={120}
            error={errorFor(added, 'name')}
          />
          <Input
            label={t('emailLabel')}
            name="email"
            type="email"
            maxLength={254}
            error={errorFor(added, 'email')}
          />
          <Select
            label={t('phoneCountryLabel')}
            name="phoneCountry"
            defaultValue={phoneDefault?.country ?? ''}
            options={[{ value: '', label: t('phoneCountryNone') }, ...phoneCountries]}
            data-testid="phone-country"
            data-default-step={phoneDefault?.step ?? 'none'}
          />
          <Input
            label={t('phoneLabel')}
            name="phone"
            type="tel"
            maxLength={32}
            error={errorFor(added, 'phone')}
          />
          <div className="flex flex-col gap-2 sm:col-span-2">
            <FormError result={added} />
            <Button type="submit" loading={adding} className="self-start">
              {t('add')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * JEIGER people to invite by account (TASK-170 · `EVT-11`). The first page is
 * the server's; typing searches by display name, an older answer is dropped,
 * and clearing the box goes back to the first page.
 */
function InviteePicker({
  csrf,
  eventId,
  initial,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly initial: readonly InviteeSuggestion[];
}): React.JSX.Element {
  const t = useTranslations('events.participants');
  const router = useRouter();
  const searchId = useId();
  const { query, type, people, searched, searching } = useInviteeSearch(eventId, initial);
  const [invited, inviteAction, inviting] = useActionState(addParticipant, undefined);

  useEffect(() => {
    if (invited?.ok === true) router.refresh();
  }, [invited, router]);

  const emptySentence = searched ? t('pickerNoMatch') : t('pickerEmpty');

  return (
    <section
      aria-labelledby={`${searchId}-heading`}
      className="flex flex-col gap-3 rounded-md border border-border p-3"
      data-testid="invitee-picker"
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${searchId}-heading`} className="type-label">
          {t('pickerHeading')}
        </h3>
        <p className="text-xs text-foreground-muted">{t('pickerHint')}</p>
      </div>
      <Input
        id={searchId}
        label={t('pickerSearchLabel')}
        type="search"
        value={query}
        maxLength={100}
        autoComplete="off"
        onChange={(event) => type(event.target.value)}
      />
      <FormError result={invited} />
      <output className="sr-only" aria-live="polite">
        {searching ? t('pickerSearching') : ''}
      </output>
      {people.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          {searching ? t('pickerSearching') : emptySentence}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('pickerListLabel')}>
          {people.map((person) => (
            <li
              key={person.userId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <span className="flex flex-col gap-1">
                <span className="text-sm font-semibold">{person.displayName}</span>
                <span className="flex flex-wrap gap-1">
                  {person.sources.map((source) => (
                    <Badge key={source} size="sm">
                      {t(`source.${source}`)}
                    </Badge>
                  ))}
                </span>
              </span>
              <form action={inviteAction}>
                <EventFields csrf={csrf} eventId={eventId} />
                <input type="hidden" name="userId" value={person.userId} />
                <input type="hidden" name="name" value={person.displayName} />
                <Button
                  type="submit"
                  size="sm"
                  loading={inviting}
                  aria-label={t('pickerInvite', { name: person.displayName })}
                >
                  {t('pickerInviteShort')}
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
