/**
 * One appointment (`SVC-1`; TASK-094c) — the page the customer's
 * `business.appointment_update` email links to (`appointmentPath`), read over
 * `GET /me/appointments/:id`, the narrow read this task added to the owner.
 *
 * Cancel is drawn from `canCancelAppointment`, the transition table
 * `AppointmentService.cancelOwn` asks; it is never gated, because nobody may
 * be kept in an appointment by a switch.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { canCancelAppointment } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { CancelAppointment } from '@/components/services/appointment-panels';
import { business as listing } from '@/lib/server/business';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused, myAppointment } from '@/lib/server/services';
import { hasSessionCookie } from '@/lib/server/session';
import {
  MY_APPOINTMENTS_PATH,
  appointmentOutcomeParam,
  appointmentPath,
  idParam,
} from '@/lib/services-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('services.appointments');
  return { title: t('one'), robots: { index: false, follow: false } };
}

export default async function AppointmentPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ appointmentId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ appointmentId }, query, t, format, signedIn] = await Promise.all([
    params,
    searchParams,
    getTranslations('services.appointments'),
    getFormatter(),
    hasSessionCookie(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(appointmentPath(appointmentId))}`);
  if (idParam(appointmentId) === undefined) notFound();

  const appointment = await myAppointment(appointmentId);
  if (appointment === null) notFound();
  if (isRefused(appointment)) {
    return (
      <section className="flex max-w-2xl flex-col gap-3">
        <h1 className="type-h2">{t('one')}</h1>
        <p className="text-sm">{appointment.message}</p>
      </section>
    );
  }

  const place = await listing(appointment.businessId);
  const name = place?.name ?? t('unknownBusiness');
  const done = appointmentOutcomeParam(query['done']);
  const zone = place?.timezone ?? undefined;
  const when = (iso: string): string =>
    format.dateTime(new Date(iso), {
      dateStyle: 'full',
      timeStyle: 'short',
      ...(zone === undefined || zone === null ? {} : { timeZone: zone }),
    });

  return (
    <section className="flex max-w-2xl flex-col gap-5">
      <header className="space-y-2">
        <p className="text-sm">
          <Link
            href={MY_APPOINTMENTS_PATH as Route}
            className="text-link underline underline-offset-2"
          >
            {t('all')}
          </Link>
        </p>
        <h1 className="type-h2">{t('heading', { name })}</h1>
        {done === undefined ? null : (
          <output
            className="block rounded-md border border-success bg-success-soft px-3 py-2 text-sm"
            data-testid="appointment-outcome"
            data-outcome={done}
          >
            {t(`outcomes.${done}`, { name })}
          </output>
        )}
      </header>
      <dl className={glassPanel('grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 p-5 text-sm')}>
        <dt className="text-foreground-muted">{t('when')}</dt>
        <dd data-testid="appointment-when">{when(appointment.startsAt)}</dd>
        <dt className="text-foreground-muted">{t('status')}</dt>
        <dd data-testid="appointment-status" data-status={appointment.status}>
          {t(`statuses.${appointment.status}`)}
        </dd>
        {appointment.note === null ? null : (
          <>
            <dt className="text-foreground-muted">{t('note')}</dt>
            <dd className="whitespace-pre-line">{appointment.note}</dd>
          </>
        )}
      </dl>
      {appointment.status === 'requested' ? (
        <p className="text-sm text-foreground-muted">{t('pending', { name })}</p>
      ) : null}
      {canCancelAppointment(appointment.status) ? (
        <CancelAppointment csrf={await csrfToken()} appointmentId={appointment.id} />
      ) : null}
    </section>
  );
}
