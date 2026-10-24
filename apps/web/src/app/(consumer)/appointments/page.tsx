/**
 * My appointments (`SVC-1`, feature map §21 row 5 "Book"; TASK-094c) — every
 * appointment this account has asked a business for, latest first.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { business as listing } from '@/lib/server/business';
import { isRefused, myAppointments } from '@/lib/server/services';
import { hasSessionCookie } from '@/lib/server/session';
import { MY_APPOINTMENTS_PATH, appointmentPath } from '@/lib/services-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('services.appointments');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function MyAppointmentsPage(): Promise<React.JSX.Element> {
  const [t, format, signedIn] = await Promise.all([
    getTranslations('services.appointments'),
    getFormatter(),
    hasSessionCookie(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(MY_APPOINTMENTS_PATH)}`);

  const appointments = await myAppointments();
  const items = appointments === null || isRefused(appointments) ? [] : appointments.items;
  // One cached public read per business, for its name.
  const names = new Map(
    await Promise.all(
      [...new Set(items.map((item) => item.businessId))].map(
        async (id) => [id, (await listing(id))?.name] as const,
      ),
    ),
  );

  return (
    <section className="flex max-w-3xl flex-col gap-6">
      <header className="space-y-1">
        <h1 className="type-h2">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </header>
      {items.length === 0 ? (
        <p className={glassPanel('text-sm p-4')} data-testid="no-appointments">
          {t('empty')}
        </p>
      ) : (
        <ul className={glassPanel('divide-y divide-border px-4')}>
          {items.map((appointment) => (
            <li key={appointment.id} className="py-3">
              <Link
                href={appointmentPath(appointment.id) as Route}
                className="block space-y-1"
                data-testid="my-appointment"
                data-status={appointment.status}
              >
                <span className="block font-medium">
                  {names.get(appointment.businessId) ?? t('unknownBusiness')}
                </span>
                <span className="block text-sm text-foreground-muted">
                  {/* The reader's own zone: a list of things in somebody's diary. */}
                  {format.dateTime(new Date(appointment.startsAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                  {' · '}
                  {t(`statuses.${appointment.status}`)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
