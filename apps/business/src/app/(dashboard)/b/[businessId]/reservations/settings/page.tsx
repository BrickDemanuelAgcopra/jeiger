/**
 * The booking terms (P81b · `RST-1`).
 *
 * The form is drawn unconditionally. `PUT …/settings` carries
 * `@Requires('reservations')` and `can()`'s category step needs the listing's
 * categories, which the API's guard puts on the **write** request alone — so
 * this app cannot know in advance whether the save will be allowed, and a
 * screen that guessed would either hide a form that works or show one that
 * does not. A plan denial comes back as `reason: 'plan'` on the save.
 *
 * The platform's own rules are read beside it and rendered as hints, because
 * `reservation.booking_rules` is region-scoped: a business narrows them and
 * cannot widen them, and it deserves to see the numbers it is narrowing.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { SettingsForm } from '@/components/reservations/settings-form';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { reservationRules, reservationSettings } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.settings') };
}

export default async function ReservationSettingsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t] = await Promise.all([params, getTranslations('reservations')]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [settings, rules] = await Promise.all([
    reservationSettings(businessId),
    reservationRules(businessId),
  ]);

  return (
    <>
      <PageHeader title={t('tabs.settings')} description={t('settings.subtitle')} />
      <ReservationTabs businessId={businessId} active="settings" />

      <Panel title={t('settings.title')} description={t('settings.hint')}>
        {settings.ok ? (
          <SettingsForm
            businessId={businessId}
            settings={settings.data}
            rules={rules.ok ? rules.data : null}
            csrfField={<CsrfField />}
            copy={{
              accepting: t('settings.accepting'),
              acceptingHint: t('settings.acceptingHint'),
              waitlistOpen: t('settings.waitlistOpen'),
              waitlistOpenHint: t('settings.waitlistOpenHint'),
              minParty: t('settings.minParty'),
              maxParty: t('settings.maxParty'),
              maxPartyHint: t('settings.maxPartyHint'),
              intervalMinutes: t('settings.intervalMinutes'),
              intervalHint: t('settings.intervalHint'),
              minNotice: t('settings.minNotice'),
              minNoticeHint: t('settings.minNoticeHint'),
              maxDaysAhead: t('settings.maxDaysAhead'),
              maxDaysAheadHint: t('settings.maxDaysAheadHint'),
              durations: t('settings.durations'),
              durationsHint: t('settings.durationsHint'),
              durationParty: t('settings.durationParty'),
              durationMinutes: t('settings.durationMinutes'),
              policy: t('settings.policy'),
              policyHint: t('settings.policyHint'),
              freeCancel: t('settings.freeCancel'),
              lateFee: t('settings.lateFee'),
              noShowFee: t('settings.noShowFee'),
              currency: t('settings.currency'),
              cardRequired: t('settings.cardRequired'),
              cardFromParty: t('settings.cardFromParty'),
              cardRules: {
                never: t('settings.cardRules.never'),
                always: t('settings.cardRules.always'),
                from_party: t('settings.cardRules.from_party'),
              },
              feesRecorded: t('settings.feesRecorded'),
              holdHint: t('settings.holdHint'),
              save: t('settings.save'),
              saved: t('settings.saved'),
              pause: t('settings.pause'),
              paused: t('settings.pausedDone'),
            }}
          />
        ) : (
          <ReadNotice reason={settings.reason} />
        )}
      </Panel>

      {/*
        Explained, never edited here: every figure is a Central Settings row
        resolved for this listing's country. A console that offered to change
        them would be offering to change the platform.
      */}
      <Panel title={t('settings.platform')} description={t('settings.platformHint')}>
        {rules.ok ? (
          <dl className="grid gap-3 sm:grid-cols-2" data-testid="platform-rules">
            <Figure label={t('settings.ruleHold')} value={String(rules.data.holdMinutes)} />
            <Figure label={t('settings.ruleInterval')} value={String(rules.data.intervalMinutes)} />
            <Figure label={t('settings.ruleMaxParty')} value={String(rules.data.maxPartySize)} />
            <Figure
              label={t('settings.ruleMinNotice')}
              value={String(rules.data.bookingRules.minNoticeMinutes)}
            />
            <Figure
              label={t('settings.ruleMaxDays')}
              value={String(rules.data.bookingRules.maxDaysAhead)}
            />
            <Figure label={t('settings.ruleGrace')} value={String(rules.data.noShowGraceMinutes)} />
            <Figure
              label={t('settings.ruleReminders')}
              value={
                rules.data.reminderOffsetsMinutes.length === 0
                  ? t('settings.ruleNoReminders')
                  : rules.data.reminderOffsetsMinutes.join(', ')
              }
            />
            <Figure
              label={t('settings.ruleClaimWindow')}
              value={String(rules.data.waitlist.claimWindowMinutes)}
            />
          </dl>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>
    </>
  );
}

function Figure({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): React.JSX.Element {
  return (
    <div>
      <dt className="text-sm text-foreground-muted">{label}</dt>
      <dd className="text-sm">{value}</dd>
    </div>
  );
}
