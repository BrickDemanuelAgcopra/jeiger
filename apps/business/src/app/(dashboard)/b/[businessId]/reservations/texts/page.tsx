/**
 * Texts (P97d · `RST-2`; feature map §22 row 3 "two-way texting"; the API is
 * P97b's, ADR-131 §3).
 *
 * ## A thread is a booking, a party or an order — never a person
 *
 * The host texts the number a row carries, which the guest gave for exactly
 * this, so a thread is `?subject=&id=` and there is no list of "conversations"
 * to page through: the API has none, because a person is not what is being
 * texted. Without a subject the page offers today's rows that **carry a
 * number** — the book, the line, the to-go pickups — since the API refuses a
 * text to a row without one. A reply is threaded onto the last text sent to its
 * number, so it arrives here on the row it answers.
 *
 * ## The rules are the owner's, read — not restated
 *
 * How long after a row closes it may still be texted and how many texts a day
 * the restaurant may send are `guest_manager.texting`, read through
 * `GET …/floor/settings/rules`; a refusal past either is the API's sentence
 * under the composer, which keeps what was typed (P88e).
 *
 * Reading a thread is never gated; sending is the add-on (P81b: the form is
 * drawn and the write answers).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { GUEST_TEXT_MAX, isOpenToGo, type GuestTextSubject } from '@jeiger/contracts';
import { cn } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { TextComposer } from '@/components/guest-manager/guest-manager-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { textSubjectOf, textThreadPath, type TextSubject } from '@/lib/guest-manager';
import { can } from '@/lib/membership';
import { bookingsOnDay, todayAt, windowOfDay } from '@/lib/reservation-day';
import { reservationTabPath } from '@/lib/reservation-nav';
import { businessDetail } from '@/lib/server/business';
import { guestManagerRules, guestTexts, toGoOrders } from '@/lib/server/guest-manager';
import { membership } from '@/lib/server/memberships';
import { reservation, reservations, waitlistLine } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.texts') };
}

interface Textable {
  readonly subject: TextSubject;
  readonly name: string | null;
  readonly phone: string;
  readonly at: string;
}

export default async function TextsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('reservations'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const detail = await businessDetail(businessId);
  const zone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';
  const now = new Date();
  const today = todayAt(zone, now);
  const subject = textSubjectOf(query);

  const [book, line, orders, rules] = await Promise.all([
    reservations(businessId, windowOfDay(today, zone)),
    waitlistLine(businessId),
    toGoOrders(businessId, today),
    guestManagerRules(businessId),
  ]);

  const time = (iso: string): string =>
    format.dateTime(new Date(iso), { timeZone: zone, hour: 'numeric', minute: '2-digit' });
  const noName = t('texts.noName');

  // Today's rows that carry a number — the only ones the API will text.
  const choices: Record<GuestTextSubject, Textable[]> = {
    reservation: book.ok
      ? bookingsOnDay(book.data.items, today, zone).flatMap((row) =>
          row.guestPhone === null
            ? []
            : [
                {
                  subject: { subjectType: 'reservation', subjectId: row.id },
                  name: row.guestName,
                  phone: row.guestPhone,
                  at: row.startsAt,
                },
              ],
        )
      : [],
    waitlist: line.ok
      ? line.data.flatMap((row) =>
          row.guestPhone === null
            ? []
            : [
                {
                  subject: { subjectType: 'waitlist', subjectId: row.id },
                  name: row.guestName,
                  phone: row.guestPhone,
                  at: row.joinedAt,
                },
              ],
        )
      : [],
    to_go: orders.ok
      ? orders.data.flatMap((row) =>
          row.guestPhone === null || !isOpenToGo(row.status)
            ? []
            : [
                {
                  subject: { subjectType: 'to_go', subjectId: row.id },
                  name: row.guestName,
                  phone: row.guestPhone,
                  at: row.pickupAt,
                },
              ],
        )
      : [],
  };

  // Who the chosen thread is with: today's rows first, then the one booking
  // read for a thread opened from another day's book. A row none of those can
  // name (a party that left the line, an order from another day) is named by
  // its kind alone — the thread is still the thread.
  let chosen: Textable | undefined =
    subject === null
      ? undefined
      : choices[subject.subjectType].find((row) => row.subject.subjectId === subject.subjectId);
  if (subject !== null && chosen === undefined && subject.subjectType === 'reservation') {
    const one = await reservation(businessId, subject.subjectId);
    if (one.ok && one.data.guestPhone !== null) {
      chosen = {
        subject,
        name: one.data.guestName,
        phone: one.data.guestPhone,
        at: one.data.startsAt,
      };
    }
  }
  const thread = subject === null ? null : await guestTexts(businessId, subject);

  return (
    <>
      <PageHeader title={t('tabs.texts')} description={t('texts.subtitle')} />
      <ReservationTabs businessId={businessId} active="texts" />

      {rules.ok ? (
        <p className="text-sm text-foreground-muted" data-testid="texts-rules">
          {t('texts.rules', {
            window: rules.data.texting.windowHours,
            cap: rules.data.texting.dailyCap,
          })}
        </p>
      ) : null}

      {subject === null ? null : (
        <Panel
          title={t('texts.threadTitle', {
            kind: t(`texts.kinds.${subject.subjectType}`),
            name: chosen?.name ?? noName,
          })}
          description={chosen === undefined ? t('texts.unnamed') : chosen.phone}
          actions={
            <Link
              href={reservationTabPath(businessId, 'texts') as Route}
              className="text-sm text-link underline underline-offset-2"
            >
              {t('texts.back')}
            </Link>
          }
        >
          {thread === null ? null : !thread.ok ? (
            <ReadNotice reason={thread.reason} />
          ) : thread.data.length === 0 ? (
            <EmptyNotice>{t('texts.empty')}</EmptyNotice>
          ) : (
            <ol className="space-y-2" aria-label={t('texts.threadLabel')} data-testid="text-thread">
              {thread.data.map((text) => (
                <li
                  key={text.id}
                  className={cn(
                    'max-w-prose rounded-md border border-border px-3 py-2 text-sm',
                    text.direction === 'out' ? 'ml-auto bg-surface-muted' : 'bg-surface',
                  )}
                  data-testid={`text-${text.direction}`}
                >
                  <p className="text-xs text-foreground-muted">
                    {t(`texts.directions.${text.direction}`, { time: time(text.createdAt) })}
                  </p>
                  <p className="whitespace-pre-line">{text.body}</p>
                </li>
              ))}
            </ol>
          )}
          <div className="mt-4">
            <TextComposer
              businessId={businessId}
              subject={subject}
              bodyMax={GUEST_TEXT_MAX}
              csrfField={<CsrfField />}
            />
          </div>
        </Panel>
      )}

      <Panel title={t('texts.chooseTitle')} description={t('texts.chooseHint')}>
        {book.ok ? null : <ReadNotice reason={book.reason} />}
        {line.ok ? null : <ReadNotice reason={line.reason} />}
        {orders.ok ? null : <ReadNotice reason={orders.reason} />}
        <div className="grid gap-4 md:grid-cols-3">
          {(['reservation', 'waitlist', 'to_go'] as const).map((kind) => (
            <section key={kind} aria-labelledby={`texts-${kind}`} className="space-y-2">
              <h3 id={`texts-${kind}`} className="type-label">
                {t(`texts.groups.${kind}`)}
              </h3>
              {choices[kind].length === 0 ? (
                <EmptyNotice>{t('texts.none')}</EmptyNotice>
              ) : (
                <ul className="space-y-1 text-sm">
                  {choices[kind].map((row) => (
                    <li key={row.subject.subjectId}>
                      <Link
                        href={textThreadPath(businessId, row.subject) as Route}
                        className="text-link underline underline-offset-2"
                        aria-current={
                          subject?.subjectId === row.subject.subjectId ? 'page' : undefined
                        }
                        data-testid={`texts-open-${row.subject.subjectId}`}
                      >
                        {row.name ?? noName}
                      </Link>{' '}
                      <span className="text-foreground-muted">{time(row.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      </Panel>
    </>
  );
}
