/**
 * One guest (P97d · `RST-2`; feature map §22 row 3 "guest profiles", "visit
 * notes", "email capture"; the API is P97b's, ADR-131 §1–§2).
 *
 * The record the book keeps, the host's tags and standing note, an address the
 * guest gave with their consent, and the recent visits with the note written
 * on each (from the floor, or on the booking).
 *
 * Tags, the note and capturing an address are the add-on; the forms are drawn
 * and the write answers (P81b). **Forgetting** an address is never gated — a
 * restaurant whose add-on lapsed must still be able to honour a guest who
 * withdrew consent — and is what the form becomes once an address is on file.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { GUEST_NOTE_MAX, GuestIdSchema } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { GuestEmailForm, GuestProfileForm } from '@/components/guest-manager/guest-manager-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { can } from '@/lib/membership';
import { reservationTabPath } from '@/lib/reservation-nav';
import { businessDetail } from '@/lib/server/business';
import { guestProfile } from '@/lib/server/guest-manager';
import { membership } from '@/lib/server/memberships';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('guests.profileTitle') };
}

export default async function GuestProfilePage({
  params,
}: {
  readonly params: Promise<{ businessId: string; guestId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId, guestId }, t, format] = await Promise.all([
    params,
    getTranslations('reservations'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;
  // A digest is 32 hex characters; anything else is no guest of anybody's.
  if (!GuestIdSchema.safeParse(guestId).success) notFound();

  const [profile, detail] = await Promise.all([
    guestProfile(businessId, guestId),
    businessDetail(businessId),
  ]);
  if (!profile.ok && profile.reason === 'not_found') notFound();
  const zone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';
  const when = (iso: string): string =>
    format.dateTime(new Date(iso), {
      timeZone: zone,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  const back = (
    <Link
      href={reservationTabPath(businessId, 'guests') as Route}
      className="text-sm text-link underline underline-offset-2"
    >
      {t('guests.back')}
    </Link>
  );

  if (!profile.ok) {
    return (
      <>
        <PageHeader title={t('guests.profileTitle')} actions={back} />
        <ReservationTabs businessId={businessId} active="guests" />
        <ReadNotice reason={profile.reason} />
      </>
    );
  }
  const guest = profile.data;
  const visitStatus = (kind: 'reservation' | 'waitlist', status: string): string => {
    const key = kind === 'reservation' ? `statuses.${status}` : `waitlist.statuses.${status}`;
    return t.has(key) ? t(key) : status;
  };

  return (
    <>
      <PageHeader
        title={guest.name ?? t('guests.noName')}
        description={t('card.history', {
          visits: guest.history.visits,
          noShows: guest.history.noShows,
          lateCancels: guest.history.lateCancels,
        })}
        actions={back}
      />
      <ReservationTabs businessId={businessId} active="guests" />

      <Panel title={t('guests.profileTitle')} description={t('guests.profileHint')}>
        <div className="mb-4 flex flex-wrap gap-2">
          {guest.hasAccount ? <Badge size="sm">{t('guests.account')}</Badge> : null}
          <span className="text-sm text-foreground-muted">
            {t('guests.lastSeen', { day: when(guest.lastSeenAt) })}
          </span>
        </div>
        <GuestProfileForm
          businessId={businessId}
          guestId={guest.guestId}
          tags={guest.tags}
          note={guest.note}
          noteMax={GUEST_NOTE_MAX}
          csrfField={<CsrfField />}
        />
      </Panel>

      <Panel title={t('guests.emailTitle')} description={t('guests.emailHint')}>
        {guest.emailConsentAt === null ? null : (
          <p className="mb-2 text-sm text-foreground-muted" data-testid="guest-consent-at">
            {t('guests.consentAt', { when: when(guest.emailConsentAt) })}
          </p>
        )}
        <GuestEmailForm
          // Capturing and forgetting are different forms: key on which one this is.
          key={guest.email === null ? 'capture' : 'forget'}
          businessId={businessId}
          guestId={guest.guestId}
          email={guest.email}
          csrfField={<CsrfField />}
        />
      </Panel>

      <Panel title={t('guests.visitsTitle')} description={t('guests.visitsHint')}>
        {guest.visits.length === 0 ? (
          <EmptyNotice>{t('guests.noVisits')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border" data-testid="guest-visits">
            {guest.visits.map((visit) => (
              <li key={`${visit.kind}:${visit.id}`} className="space-y-1 py-3 first:pt-0 last:pb-0">
                <p className="text-sm">
                  <span className="font-medium">{when(visit.at)}</span>{' '}
                  <span className="text-foreground-muted">
                    {t('guests.visitLine', {
                      kind: t(`guests.visitKinds.${visit.kind}`),
                      count: visit.partySize,
                      status: visitStatus(visit.kind, visit.status),
                    })}
                  </span>
                </p>
                {visit.visitNote === null ? null : (
                  <p className="text-sm" data-testid="guest-visit-note">
                    {t('card.hostNote', { text: visit.visitNote })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
