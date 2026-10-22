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
 */

import { useActionState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import type { EventParticipant } from '@jeiger/contracts';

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

      {locked || full ? null : (
        <form
          ref={form}
          {...addForm}
          aria-label={t('addLabel')}
          className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2"
        >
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
