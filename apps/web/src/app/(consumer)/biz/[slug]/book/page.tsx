/**
 * Book an appointment (`SVC-1`, `BIZ-5`'s Book button; feature map §21 row 5
 * "Book"; TASK-094c).
 *
 * `GET /businesses/:id/appointments/options` answers one of three things and
 * each is its own rendering: **off** is a sentence; **booking_url** is the
 * business's own https link (it books elsewhere, and a JEIGER form in front of
 * it would be a form that goes nowhere); **jeiger** is the open slots, grouped
 * by the business's local day. The times are public — "are they free on
 * Tuesday?" is why somebody opens the page — and asking for one needs an
 * account.
 *
 * `?lead=` is the quote this appointment is about, when it came from the
 * comparison; the API checks it is the caller's lead at this business.
 *
 * The Book button that opens this is keyed on the `appointments` taxonomy
 * attribute, the arrangement q530 and q542 record for Request Quote and
 * Reserve.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { groupAppointmentSlotsByDay } from '@jeiger/contracts';

import { AppointmentPicker } from '@/components/services/appointment-panels';
import { OutboundLink } from '@/components/business/outbound-link';
import { csrfToken } from '@/lib/server/csrf';
import { loadBusinessPage } from '@/lib/server/business-page';
import { appointmentOptions, isRefused } from '@/lib/server/services';
import { hasSessionCookie } from '@/lib/server/session';
import { businessBookPath, idParam } from '@/lib/services-view';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const [{ slug }, t] = await Promise.all([params, getTranslations('services.book')]);
  return { title: t('title'), alternates: { canonical: businessBookPath(slug) } };
}

export default async function BookAppointmentPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ slug }, query, t, locale, signedIn] = await Promise.all([
    params,
    searchParams,
    getTranslations('services.book'),
    getLocale(),
    hasSessionCookie(),
  ]);
  const page = await loadBusinessPage(slug);
  const target = page.business;
  const leadId = idParam(query['lead']);
  const options = await appointmentOptions(target.id);

  const header = (
    <header className="space-y-1">
      <h2 className="type-h2">{t('heading', { name: target.name })}</h2>
      {leadId === undefined ? null : (
        <p className="text-sm text-foreground-muted" data-testid="book-about-quote">
          {t('aboutQuote')}
        </p>
      )}
    </header>
  );

  if (options === null || isRefused(options) || options.mode === 'off') {
    return (
      <section className="flex max-w-2xl flex-col gap-3">
        {header}
        <p className="text-sm" data-testid="book-unavailable">
          {isRefused(options) && options.status === 503
            ? t('unavailable')
            : t('off', { name: target.name })}
        </p>
      </section>
    );
  }

  if (options.mode === 'booking_url') {
    return (
      <section className="flex max-w-2xl flex-col gap-3">
        {header}
        <p className="text-sm">{t('external', { name: target.name })}</p>
        {options.bookingUrl === null || !options.bookingUrl.startsWith('https://') ? null : (
          <>
            {/* TASK-339: counted when followed — which listing and when, never who. */}
            <OutboundLink
              href={options.bookingUrl}
              csrf={await csrfToken()}
              businessId={target.id}
              kind="appointment_booking"
              className="self-start text-sm font-medium text-link underline underline-offset-2"
              data-testid="book-external"
            >
              {t('externalLink')}
            </OutboundLink>
            <p className="text-sm text-foreground-subtle">{t('externalLeaves')}</p>
          </>
        )}
      </section>
    );
  }

  const timezone = options.timezone;
  const days = timezone === null ? [] : groupAppointmentSlotsByDay(options.slots, timezone);

  return (
    <section className="flex max-w-2xl flex-col gap-5">
      {header}
      {timezone === null ? (
        <p className="text-sm" data-testid="book-no-timezone">
          {t('noTimezone')}
        </p>
      ) : days.length === 0 ? (
        <p className="text-sm" data-testid="book-no-slots">
          {t('none')}
        </p>
      ) : !signedIn ? (
        <>
          <ul className="flex flex-col gap-1 text-sm" data-testid="book-days">
            {days.map((day) => (
              <li key={day.date}>
                {new Intl.DateTimeFormat(locale, {
                  timeZone: timezone,
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                }).format(new Date(day.slots[0] ?? day.date))}
                {' — '}
                {t('slotCount', { count: day.slots.length })}
              </li>
            ))}
          </ul>
          <Link
            href={`/login?next=${encodeURIComponent(businessBookPath(slug, leadId))}` as Route}
            className="self-start text-sm font-medium text-link underline underline-offset-2"
            data-testid="book-sign-in"
          >
            {t('signIn')}
          </Link>
        </>
      ) : (
        <AppointmentPicker
          csrf={await csrfToken()}
          businessId={target.id}
          leadId={leadId}
          days={days}
          timezone={timezone}
          locale={locale}
        />
      )}
    </section>
  );
}
