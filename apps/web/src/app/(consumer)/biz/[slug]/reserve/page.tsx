/**
 * Reserve a table (`RST-1`, feature map §22 row 1 "Consumer": "availability,
 * date/time, party size, seating preference, guaranteed area, guest details,
 * special requests"; P81b · TASK-081b).
 *
 * ## One page, three steps, and the URL is the state
 *
 * Choose a party and a date → choose a time, which holds the table → give your
 * details, which books it. Each step's values are in the query string, so a
 * reload, a back button and a link sent to whoever is coming to dinner all
 * mean the same thing — and, once a table is held, so that the hold survives a
 * refresh instead of being stranded in component state while its five minutes
 * run out.
 *
 * ## The first two steps are public
 *
 * "Do they have a table at eight?" is the reason this page exists, and a
 * sign-in wall in front of it would be a wall in front of the product.
 * *Holding* a table needs an account, because it takes inventory away from
 * other people — so the sign-in prompt is on the times, not on the page.
 *
 * ## A restaurant that is not taking bookings says so
 *
 * `accepting: false` is an ordinary answer: a restaurant that has stopped, or
 * that has never set itself up. It is a sentence, not an empty list of times,
 * and it offers the waitlist when that is open instead.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { cardRequiredFor, reservationDates, type SlotPeriod } from '@jeiger/contracts';

import { ConfirmForm } from '@/components/reservations/confirm-form';
import { SlotPicker, type PickerSlot } from '@/components/reservations/slot-picker';
import { joinWaitlistPath, partySizeChoices, readReserveQuery } from '@/lib/reservation-view';
import { csrfToken } from '@/lib/server/csrf';
import { loadBusinessPage } from '@/lib/server/business-page';
import {
  availability,
  isRefused,
  myReservation,
  reservationOptions,
  savedCards,
} from '@/lib/server/restaurant';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const [{ slug }, t] = await Promise.all([params, getTranslations('reservations')]);
  return { title: t('reserve.title'), alternates: { canonical: `/biz/${slug}/reserve` } };
}

export default async function ReservePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ slug }, rawQuery, t, format, signedIn] = await Promise.all([
    params,
    searchParams,
    getTranslations('reservations'),
    getFormatter(),
    hasSessionCookie(),
  ]);

  const page = await loadBusinessPage(slug);
  const options = await reservationOptions(page.business.id);

  if (options === null || isRefused(options)) {
    // A listing that takes no bookings at all, or one whose restaurant
    // capability is switched off for this deployment. Neither is an error.
    return (
      <section className="space-y-3">
        <h1 className="type-h2">{t('reserve.title')}</h1>
        <p className="text-sm" data-testid="reserve-unavailable">
          {isRefused(options) ? options.message : t('reserve.notOffered')}
        </p>
      </section>
    );
  }

  const zone = options.timezone ?? 'UTC';
  const query = readReserveQuery(rawQuery);
  const partySize = clamp(query.partySize ?? options.minParty, options.minParty, options.maxParty);

  const dates = reservationDates(zone, new Date(), options.maxDaysAhead);
  const date = query.date !== undefined && dates.includes(query.date) ? query.date : dates[0];
  /* c8 ignore next -- `reservationDates` always answers at least today. */
  if (date === undefined) notFound();

  const header = (
    <header className="space-y-1">
      <h1 className="type-h2">{t('reserve.heading', { name: options.businessName })}</h1>
      <p className="text-sm text-foreground-muted">{t('reserve.subtitle')}</p>
    </header>
  );

  if (!options.accepting) {
    return (
      <section className="space-y-3">
        {header}
        <p className="text-sm" data-testid="reserve-not-accepting">
          {t('reserve.notAccepting')}
        </p>
        {options.waitlistOpen ? (
          <Link
            href={joinWaitlistPath(slug) as Route}
            className="text-sm text-link underline underline-offset-2"
            data-testid="reserve-to-waitlist"
          >
            {t('reserve.joinInstead')}
          </Link>
        ) : null}
      </section>
    );
  }

  /* ------------------------------------------------- step 3: the details */

  if (query.hold !== undefined) {
    const hold = await myReservation(query.hold);

    if (hold === null || isRefused(hold) || hold.status !== 'held') {
      /*
       * The hold lapsed, or it is not this account's, or it was already
       * confirmed. All three come back here at the same date and party, which
       * is what the person was doing — rather than an error page about an id
       * they never saw.
       */
      return (
        <section className="space-y-3">
          {header}
          <p className="text-sm" data-testid="hold-lost">
            {t('reserve.holdLost')}
          </p>
          <Link
            href={`/biz/${slug}/reserve?date=${date}&partySize=${String(partySize)}` as Route}
            className="text-sm text-link underline underline-offset-2"
            data-testid="reserve-start-over"
          >
            {t('reserve.pickAgain')}
          </Link>
        </section>
      );
    }

    // The restaurant's own policy, asked with the same contracts rule the API
    // asks. A card is *named*, never entered: nothing about one transits here.
    const cardNeeded = cardRequiredFor(hold.policy, hold.partySize);
    const cards = cardNeeded ? await savedCards() : null;
    const csrf = await csrfToken();

    return (
      <section className="space-y-4">
        {header}
        <p className="text-sm" data-testid="hold-summary">
          {t('reserve.holding', {
            when: format.dateTime(new Date(hold.startsAt), {
              timeZone: zone,
              dateStyle: 'full',
              timeStyle: 'short',
            }),
            count: hold.partySize,
          })}
        </p>
        <ConfirmForm
          csrf={csrf}
          hold={hold}
          cardNeeded={cardNeeded}
          cards={cards === null || isRefused(cards) ? [] : cards}
          nowIso={new Date().toISOString()}
          copy={{
            guestName: t('reserve.guestName'),
            phone: t('reserve.phone'),
            phoneHint: t('reserve.phoneHint'),
            email: t('reserve.email'),
            requests: t('reserve.requests'),
            card: t('reserve.card'),
            cardHint: t('reserve.cardHint'),
            noCard: t('reserve.noCard'),
            confirm: t('reserve.confirm'),
            confirming: t('reserve.confirming'),
            holdLeft: t('reserve.holdLeft', { minutes: '{minutes}' }),
            holdGone: t('reserve.holdGone'),
          }}
        />
      </section>
    );
  }

  /* --------------------------------------- steps 1 and 2: when, and what time */

  const slots = await availability(page.business.id, date, partySize);
  const csrf = await csrfToken();

  const areaNames = Object.fromEntries(options.areas.map((area) => [area.id, area.name]));
  const picker: readonly PickerSlot[] =
    slots === null || isRefused(slots)
      ? []
      : slots.slots.map((slot) => ({
          startsAt: slot.startsAt,
          label: format.dateTime(new Date(slot.startsAt), {
            timeZone: zone,
            hour: '2-digit',
            minute: '2-digit',
          }),
          areaIds: slot.areaIds,
        }));

  const periods: Readonly<Record<SlotPeriod, string>> = {
    morning: t('reserve.periods.morning'),
    afternoon: t('reserve.periods.afternoon'),
    evening: t('reserve.periods.evening'),
  };

  return (
    <section className="space-y-6">
      {header}

      {/*
        A `GET` form: choosing a party and a date is a *read*, so it belongs in
        the URL where it can be bookmarked and shared, and it works with no
        JavaScript at all.
      */}
      <form method="get" className="flex flex-wrap items-end gap-3" data-testid="reserve-when">
        <label className="text-sm">
          <span className="mb-1 block">{t('reserve.party')}</span>
          <select
            name="partySize"
            defaultValue={String(partySize)}
            className="rounded-input border border-border bg-surface-sunken px-3 py-2"
            data-testid="reserve-party"
          >
            {partySizeChoices(options.minParty, options.maxParty).map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm">
          <span className="mb-1 block">{t('reserve.date')}</span>
          <select
            name="date"
            defaultValue={date}
            className="rounded-input border border-border bg-surface-sunken px-3 py-2"
            data-testid="reserve-date"
          >
            {dates.map((day) => (
              <option key={day} value={day}>
                {/* Formatted in the restaurant's zone: its Friday, not yours. */}
                {format.dateTime(new Date(`${day}T12:00:00Z`), {
                  timeZone: 'UTC',
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                })}
              </option>
            ))}
          </select>
        </label>

        {query.linkCode === undefined ? null : (
          <input type="hidden" name="link" value={query.linkCode} />
        )}

        <button
          type="submit"
          className="rounded-md border border-border px-4 py-2 text-sm"
          data-testid="reserve-show-times"
        >
          {t('reserve.showTimes')}
        </button>
      </form>

      {signedIn ? (
        <SlotPicker
          csrf={csrf}
          slug={slug}
          businessId={page.business.id}
          date={date}
          partySize={partySize}
          linkCode={query.linkCode}
          slots={picker}
          areaNames={areaNames}
          timezone={zone}
          copy={{
            periods,
            area: t('reserve.area'),
            anyArea: t('reserve.anyArea'),
            guarantee: t('reserve.guarantee'),
            guaranteeHint: t('reserve.guaranteeHint'),
            hold: t('reserve.hold'),
            none: t('reserve.noTimes'),
          }}
        />
      ) : (
        /*
         * The times are still shown — a visitor deciding whether to make an
         * account deserves to know there is a table at eight — but holding one
         * needs a session, so the prompt sits where the act is.
         */
        <div className="space-y-3">
          <ul className="flex flex-wrap gap-2" data-testid="reserve-times-readonly">
            {picker.map((slot) => (
              <li key={slot.startsAt} className="rounded-md border border-border px-3 py-1 text-sm">
                {slot.label}
              </li>
            ))}
          </ul>
          {picker.length === 0 ? (
            <p className="text-sm" data-testid="no-slots">
              {t('reserve.noTimes')}
            </p>
          ) : null}
          <Link
            href={
              `/login?next=${encodeURIComponent(`/biz/${slug}/reserve?date=${date}&partySize=${String(partySize)}`)}` as Route
            }
            className="text-sm text-link underline underline-offset-2"
            data-testid="reserve-signin"
          >
            {t('reserve.signInToBook')}
          </Link>
        </div>
      )}

      <p className="text-sm text-foreground-muted" data-testid="reserve-policy">
        {policySentence(options.policy, t)}
      </p>
    </section>
  );
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/**
 * The restaurant's cancellation terms, in one sentence.
 *
 * Fees are the restaurant's own and are **recorded** on the booking rather
 * than charged (PRD §12 q537), so the wording never says a guest will be
 * billed — it says what the restaurant's policy is, which is what it is.
 */
function policySentence(
  policy: { readonly freeCancelMinutes: number; readonly cardRequired: string },
  t: (key: string, values?: Record<string, string | number>) => string,
): string {
  if (policy.freeCancelMinutes === 0 && policy.cardRequired === 'never') {
    return t('reserve.policyNone');
  }
  return policy.cardRequired === 'never'
    ? t('reserve.policyFree', { minutes: policy.freeCancelMinutes })
    : t('reserve.policyCard', { minutes: policy.freeCancelMinutes });
}
