'use client';

/**
 * A Meetup's RSVPs for its hosts, on the edit page (TASK-173 · `RSVP-6`,
 * `RSVP-8`, `RSVP-9`; PRD §12 q1264, q1274).
 *
 * The settings — capacity, the deadline, +1s, and the Meetup options (Maybe,
 * approval, +1 names, the share link, hiding the list or the count) — and
 * every guest with their one status: the cost-share participants mirrored,
 * the RSVP guests with their +1s, answers and place in the queue. A guest
 * waiting for approval can be approved or declined; anybody waiting can be
 * admitted over capacity (the hosts' override). The answers download as CSV.
 *
 * The settings dispatch from `onSubmit` ({@link useKeptForm}): React 19's
 * post-action reset would put the boxes back to what the page first drew —
 * approval shown off right after it was saved on, and a second save turning
 * it off.
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Checkbox, Input } from '@jeiger/ui';
import {
  isoToZonedLocal,
  type MeetupGuestList,
  type MeetupGuestRow,
  type MeetupRsvpSettingsView,
} from '@jeiger/contracts';

import { meetupGuestLink, resendMeetupInvitation } from '@/actions/meetup-invitations.actions';
import { decideMeetupGuest, saveMeetupRsvpSettings } from '@/actions/meetup-rsvp.actions';
import { EventFields } from '@/components/events/event-fields';
import { GuestCheckIn, MeetupDoorScan } from '@/components/events/meetup-check-in';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

const OPTIONS = [
  'allowMaybe',
  'approvalRequired',
  'plusOneNamesRequired',
  'shareLinkRsvp',
  'hideGuestList',
  'hideGuestCount',
  // TASK-174 · `NOT-4` (q1280).
  'remindersEnabled',
  // TASK-175 · `EVT-16` (q1283).
  'guestUploads',
] as const;

/** The deadline as the event's own wall clock — the same text on the server and here. */
function zonedInput(iso: string | null, zone: string): string {
  if (iso === null) return '';
  const local = isoToZonedLocal(iso, zone);
  return local === undefined ? '' : `${local.date}T${local.time}`;
}

export function MeetupGuestsPanel({
  csrf,
  eventId,
  timezone,
  settings,
  guests,
  exportHref,
}: {
  readonly csrf: string;
  readonly eventId: string;
  /** The event's own zone: the deadline is read and written on its clock. */
  readonly timezone: string;
  readonly settings: MeetupRsvpSettingsView;
  readonly guests: MeetupGuestList;
  readonly exportHref: string;
}): React.JSX.Element {
  const t = useTranslations('events.meetupGuests');
  return (
    <div className="flex flex-col gap-6" data-testid="meetup-guests-panel">
      {/*
        Keyed by the deadline the server now says: the boxes are uncontrolled,
        and a refresh after the details gave the event a start must redraw the
        deadline rather than keep the first one. Not by what this form saves,
        or its own "saved" would vanish with the remount.
      */}
      <SettingsForm
        key={settings.closesAt ?? 'none'}
        csrf={csrf}
        eventId={eventId}
        timezone={timezone}
        settings={settings}
      />
      <section className="flex flex-col gap-3" aria-label={t('listLabel')}>
        <p className="text-sm" data-testid="meetup-guest-counts">
          {t('counts', {
            going: guests.counts.going,
            maybe: guests.counts.maybe,
            waitlist: guests.counts.waitlist,
            pending: guests.counts.pendingApproval,
          })}
          {guests.counts.capacity === null
            ? ''
            : ` · ${t('places', { taken: guests.counts.placesTaken, capacity: guests.counts.capacity })}`}
        </p>
        {/* TASK-223 (q1343): the door — scan a guest's code, or check them in below. */}
        <MeetupDoorScan csrf={csrf} eventId={eventId} />
        {guests.items.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('empty')}</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={t('listLabel')}>
            {guests.items.map((guest) => (
              <GuestRow key={guest.id} csrf={csrf} eventId={eventId} guest={guest} />
            ))}
          </ul>
        )}
        <a href={exportHref} className="text-sm underline underline-offset-4" download>
          {t('export')}
        </a>
      </section>
    </div>
  );
}

function SettingsForm({
  csrf,
  eventId,
  timezone,
  settings,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly timezone: string;
  readonly settings: MeetupRsvpSettingsView;
}): React.JSX.Element {
  const t = useTranslations('events.meetupGuests');
  const router = useRouter();
  const id = useId();
  const { result, pending: saving, formProps } = useKeptForm(saveMeetupRsvpSettings);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  return (
    <form {...formProps} className="flex flex-col gap-3" aria-label={t('settingsLabel')}>
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="timezone" value={timezone} />
      <input type="hidden" name="questions" value={JSON.stringify(settings.questions)} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          name="capacity"
          type="number"
          min={1}
          label={t('capacityLabel')}
          defaultValue={settings.capacity ?? ''}
          error={errorFor(result, 'capacity')}
        />
        <Input
          name="maxGuests"
          type="number"
          min={0}
          max={settings.maxGuestsCeiling}
          label={t('plusOnesLabel', { max: settings.maxGuestsCeiling })}
          defaultValue={settings.maxGuests}
          error={errorFor(result, 'maxGuests')}
        />
        <Input
          name="closesAtLocal"
          type="datetime-local"
          label={t('closesAtLabel', { zone: timezone })}
          defaultValue={zonedInput(settings.closesAt, timezone)}
          error={errorFor(result, 'closesAt')}
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="type-label">{t('optionsLegend')}</legend>
        {OPTIONS.map((option) => (
          <Checkbox
            key={option}
            id={`${id}-${option}`}
            name={option}
            label={t(`option.${option}`)}
            defaultChecked={settings.options[option]}
          />
        ))}
      </fieldset>
      <FormError result={result} />
      <div>
        <Button type="submit" loading={saving}>
          {t('save')}
        </Button>
        {result?.ok === true ? (
          <output className="ms-3 text-sm" aria-live="polite">
            {t('saved')}
          </output>
        ) : null}
      </div>
    </form>
  );
}

function GuestRow({
  csrf,
  eventId,
  guest,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly guest: MeetupGuestRow;
}): React.JSX.Element {
  const t = useTranslations('events.meetupGuests');
  const router = useRouter();
  const [result, decide, deciding] = useActionState(decideMeetupGuest, undefined);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  const decisions =
    guest.source === 'participant'
      ? []
      : guest.status === 'pending_approval'
        ? (['approve', 'decline'] as const)
        : guest.status === 'waitlist'
          ? (['admit', 'decline'] as const)
          : [];
  return (
    <li
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      data-guest-status={guest.status}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{guest.name}</span>
          <Badge size="sm">{t(`status.${guest.status}`)}</Badge>
          {guest.waitlistPosition === null ? null : (
            <span className="text-xs">{t('position', { position: guest.waitlistPosition })}</span>
          )}
          {guest.plusOnes > 0 ? (
            <span className="text-xs">
              {t('plusOnes', { count: guest.plusOnes })}
              {guest.plusOneNames.length > 0 ? ` (${guest.plusOneNames.join(', ')})` : ''}
            </span>
          ) : null}
          {guest.source === 'participant' ? (
            <span className="text-xs">{t('costShare')}</span>
          ) : null}
          {guest.source === 'email' && guest.lastSentAt !== null ? (
            <span className="text-xs text-foreground-muted">
              {t('lastSent', { at: new Date(guest.lastSentAt) })}
            </span>
          ) : null}
        </span>
        <span className="flex gap-2">
          {decisions.map((decision) => (
            <form key={decision} action={decide}>
              <EventFields csrf={csrf} eventId={eventId} />
              <input type="hidden" name="guestId" value={guest.id} />
              <input type="hidden" name="decision" value={decision} />
              <Button
                type="submit"
                size="sm"
                variant={decision === 'decline' ? 'ghost' : 'secondary'}
                loading={deciding}
                aria-label={t(`decide.${decision}`, { name: guest.name })}
              >
                {t(`decideShort.${decision}`)}
              </Button>
            </form>
          ))}
        </span>
      </div>
      <FormError result={result} />
      <GuestCheckIn csrf={csrf} eventId={eventId} guest={guest} />
      {guest.source === 'email' ? (
        <InvitationLinkActions csrf={csrf} eventId={eventId} guest={guest} />
      ) : null}
    </li>
  );
}

/** The statuses an invitation may be sent again from (q1279): not answered, not refused. */
const RESENDABLE: ReadonlySet<string> = new Set(['invited', 'sent', 'send_error']);

/**
 * An emailed guest's link (TASK-174 · `NOT-3`, q1277): copy the link they
 * were sent, replace it (the old one stops working), or send it again. The
 * link is shown in a read-only box as well as copied, for a browser that
 * refuses the clipboard.
 */
function InvitationLinkActions({
  csrf,
  eventId,
  guest,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly guest: MeetupGuestRow;
}): React.JSX.Element {
  const t = useTranslations('events.meetupGuests');
  const router = useRouter();
  const id = useId();
  const [link, ask, asking] = useActionState(meetupGuestLink, undefined);
  const [resent, resend, resending] = useActionState(resendMeetupInvitation, undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (link?.ok !== true) return;
    navigator.clipboard
      ?.writeText(link.data.url)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  }, [link]);
  useEffect(() => {
    if (resent?.ok === true) router.refresh();
  }, [resent, router]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {(['copy', 'new'] as const).map((kind) => (
          <form key={kind} action={ask}>
            <EventFields csrf={csrf} eventId={eventId} />
            <input type="hidden" name="guestId" value={guest.id} />
            <input type="hidden" name="kind" value={kind} />
            <Button
              type="submit"
              size="sm"
              variant="ghost"
              loading={asking}
              aria-label={t(`link.${kind}`, { name: guest.name })}
            >
              {t(`linkShort.${kind}`)}
            </Button>
          </form>
        ))}
        {RESENDABLE.has(guest.status) ? (
          <form action={resend}>
            <EventFields csrf={csrf} eventId={eventId} />
            <input type="hidden" name="guestId" value={guest.id} />
            <Button
              type="submit"
              size="sm"
              variant="ghost"
              loading={resending}
              aria-label={t('link.resend', { name: guest.name })}
            >
              {t('linkShort.resend')}
            </Button>
          </form>
        ) : null}
      </div>
      {link?.ok === true ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-link`} className="text-xs">
            {copied ? t('link.copied') : t('link.label')}
          </label>
          <input
            id={`${id}-link`}
            readOnly
            value={link.data.url}
            className="rounded-md border border-border bg-surface px-2 py-1 text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      ) : null}
      <FormError result={link} />
      <FormError result={resent} />
      {resent?.ok === true ? (
        <output className="text-xs" aria-live="polite">
          {t('link.resent')}
        </output>
      ) : null}
    </div>
  );
}
