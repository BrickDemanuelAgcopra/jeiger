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

import { useActionState, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import {
  InviteeSuggestionListSchema,
  type EventParticipant,
  type InviteeSuggestion,
  type InviteeSuggestionList,
} from '@jeiger/contracts';

import { addParticipant, removeParticipant } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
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
                <Badge size="sm">{t(`status.${participant.status}`)}</Badge>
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

/** Characters before typing searches on its own (the Theme box's rule, TASK-135). */
const MIN_QUERY_LENGTH = 2;
/** How long typing pauses before it searches. */
const TYPING_PAUSE_MS = 300;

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
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly InviteeSuggestion[] | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const [invited, inviteAction, inviting] = useActionState(addParticipant, undefined);
  const latest = useRef('');

  useEffect(() => {
    if (invited?.ok === true) router.refresh();
  }, [invited, router]);

  const search = useCallback(
    async (text: string): Promise<void> => {
      const q = text.trim();
      latest.current = q;
      setSearching(true);
      try {
        const params = new URLSearchParams({ q });
        const response = await fetch(
          `/api/events/${encodeURIComponent(eventId)}/invitee-suggestions?${params.toString()}`,
        );
        const parsed = response.ok
          ? InviteeSuggestionListSchema.safeParse(await response.json())
          : undefined;
        if (latest.current === q) setFound(parsed?.success === true ? parsed.data.items : []);
      } catch {
        if (latest.current === q) setFound([]);
      } finally {
        if (latest.current === q) setSearching(false);
      }
    },
    [eventId],
  );

  const type = (text: string): void => {
    setQuery(text);
    if (text.trim().length >= MIN_QUERY_LENGTH) return;
    latest.current = '';
    setFound(undefined);
    setSearching(false);
  };

  useEffect(() => {
    if (query.trim().length < MIN_QUERY_LENGTH) return;
    const pause = setTimeout(() => void search(query), TYPING_PAUSE_MS);
    return () => clearTimeout(pause);
  }, [query, search]);

  const people = found ?? initial;
  const emptySentence = found === undefined ? t('pickerEmpty') : t('pickerNoMatch');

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
