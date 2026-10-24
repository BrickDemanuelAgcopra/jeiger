'use client';

/**
 * Travel Mode, Snooze and Incognito (P72 · `DATE-7`, feature map §15; P70/P71's API).
 *
 * The rule that shapes all three: **turning something on may be gated, turning
 * it off never is.** Travel (`geo.travel_mode`) and Incognito
 * (`dating.incognito`) are `@Requires` on the way in, and their "come home" /
 * "off" routes carry nothing — so a person whose plan lapsed can always leave.
 * Snooze is gated by its flag only (`snooze_mode`; §29 sells no tier of it), and
 * waking is never gated.
 *
 * The durations offered are the server's (`snooze.durations`, `null` meaning
 * indefinite) and nothing else is accepted, so the picker is that list.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import type { DatingVisibility, MyTravel, TravelCity } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { endTravel, setIncognito, snooze, startTravel, wake } from '@/actions/dating.actions';
import { CsrfField, FormError, SubmitButton } from '@/components/forms/form-parts';
import { UpgradeNotice } from '@/components/dating/upgrade-notice';

const SELECT = 'rounded-input border border-border bg-surface-sunken px-2 py-1 text-sm';

export interface Gate {
  readonly allowed: boolean;
  readonly reason?: string | undefined;
}

export function SnoozeSection({
  visibility,
  statuses,
  csrf,
}: {
  readonly visibility: DatingVisibility;
  /** `snooze_statuses`, key → label; empty until an administrator writes copy. */
  readonly statuses: readonly { readonly key: string; readonly label: string }[];
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('dating.settings.snooze');
  const [snoozeResult, snoozeAction] = useActionState(snooze, undefined);
  const [wakeResult, wakeAction] = useActionState(wake, undefined);
  const current =
    wakeResult?.ok === true
      ? wakeResult.data
      : snoozeResult?.ok === true
        ? snoozeResult.data
        : visibility;

  return (
    <section
      aria-labelledby="snooze-heading"
      className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
    >
      <h2 id="snooze-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-body-sm text-foreground-muted">{t('explain')}</p>

      {current.snooze === null ? (
        <form action={snoozeAction} className="flex flex-wrap items-end gap-3">
          <CsrfField token={csrf} />
          <label className="flex flex-col gap-1 text-sm">
            {t('duration')}
            <select name="durationHours" className={SELECT} required defaultValue="">
              <option value="" disabled>
                {t('choose')}
              </option>
              {current.durations.map((hours) => (
                <option key={hours ?? 'indefinite'} value={hours ?? 'indefinite'}>
                  {hours === null ? t('indefinite') : t('hours', { count: hours })}
                </option>
              ))}
            </select>
          </label>
          {statuses.length === 0 ? null : (
            <label className="flex flex-col gap-1 text-sm">
              {t('status')}
              <select name="statusKey" className={SELECT} defaultValue="">
                <option value="">{t('noStatus')}</option>
                {statuses.map((status) => (
                  <option key={status.key} value={status.key}>
                    {status.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <SubmitButton pendingLabel={t('saving')}>{t('start')}</SubmitButton>
        </form>
      ) : (
        <form action={wakeAction} className="flex flex-wrap items-center gap-3">
          <CsrfField token={csrf} />
          <p className="text-sm" data-testid="snoozed">
            {current.snooze.until === null
              ? t('onIndefinite')
              : t('onUntil', { at: new Date(current.snooze.until) })}
          </p>
          <SubmitButton pendingLabel={t('saving')}>{t('wake')}</SubmitButton>
        </form>
      )}
      <FormError result={snoozeResult} />
      <FormError result={wakeResult} />
    </section>
  );
}

export function IncognitoSection({
  visibility,
  gate,
  csrf,
}: {
  readonly visibility: DatingVisibility;
  readonly gate: Gate;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('dating.settings.incognito');
  const [result, action] = useActionState(setIncognito, undefined);
  const on = result?.ok === true ? result.data.incognito : visibility.incognito;

  return (
    <section
      aria-labelledby="incognito-heading"
      className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
    >
      <h2 id="incognito-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-body-sm text-foreground-muted">{t('explain')}</p>
      {on ? (
        <form action={action} className="flex flex-wrap items-center gap-3">
          <CsrfField token={csrf} />
          <p className="text-sm">{t('on')}</p>
          <SubmitButton pendingLabel={t('saving')}>{t('turnOff')}</SubmitButton>
        </form>
      ) : gate.allowed ? (
        <form action={action}>
          <CsrfField token={csrf} />
          <input type="hidden" name="enabled" value="on" />
          <SubmitButton pendingLabel={t('saving')}>{t('turnOn')}</SubmitButton>
        </form>
      ) : (
        <UpgradeNotice feature={t('heading')} reason={gate.reason} />
      )}
      <FormError result={result} />
    </section>
  );
}

export function TravelSection({
  travel,
  cities,
  gate,
  csrf,
}: {
  readonly travel: MyTravel;
  readonly cities: readonly TravelCity[];
  readonly gate: Gate;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('dating.settings.travel');
  const [startResult, startAction] = useActionState(startTravel, undefined);
  const [endResult, endAction] = useActionState(endTravel, undefined);
  const current: MyTravel =
    endResult?.ok === true
      ? { active: false, city: null, startedAt: null }
      : startResult?.ok === true
        ? startResult.data
        : travel;

  return (
    <section
      aria-labelledby="travel-heading"
      className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
    >
      <h2 id="travel-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-body-sm text-foreground-muted">{t('explain')}</p>
      {current.active && current.city !== null ? (
        <form action={endAction} className="flex flex-wrap items-center gap-3">
          <CsrfField token={csrf} />
          <p className="text-sm">{t('in', { city: current.city.name })}</p>
          <SubmitButton pendingLabel={t('saving')}>{t('comeHome')}</SubmitButton>
        </form>
      ) : !gate.allowed ? (
        <UpgradeNotice feature={t('heading')} reason={gate.reason} />
      ) : cities.length === 0 ? (
        <p className="text-sm">{t('noCities')}</p>
      ) : (
        <form action={startAction} className="flex flex-wrap items-end gap-3">
          <CsrfField token={csrf} />
          <label className="flex flex-col gap-1 text-sm">
            {t('city')}
            <select name="locationId" className={SELECT} required defaultValue="">
              <option value="" disabled>
                {t('choose')}
              </option>
              {cities.map((city) => (
                <option key={city.locationId} value={city.locationId}>
                  {city.countryCode === null ? city.name : `${city.name} (${city.countryCode})`}
                </option>
              ))}
            </select>
          </label>
          <SubmitButton pendingLabel={t('saving')}>{t('go')}</SubmitButton>
        </form>
      )}
      <FormError result={startResult} />
      <FormError result={endResult} />
    </section>
  );
}
