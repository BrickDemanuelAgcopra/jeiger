'use client';

/**
 * Rain checks and lost time — TASK-243f (`RST-7`; ADR-181 §5).
 *
 * - **On a booking's page**: the credits issued for it, spent on it, and every
 *   one its organizer holds here; a form to issue one for this booking (an
 *   interrupted round, lane time lost to a fault); and, beside each open
 *   credit, a form to spend some of it on this booking.
 * - **On the bookings list**: a closure — a rain check for every booking
 *   standing in the window, worth what each paid, otherwise its places.
 *
 * A credit is never a refund: nothing here pays one out.
 */

import { useActionState, useId } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, formatMoney, Input } from '@jeiger/ui';
import {
  VENUE_RAIN_CHECK_KINDS,
  VENUE_RAIN_CHECK_REASONS,
  VENUE_RAIN_CHECK_UNITS,
  type VenueRainCheck,
  type VenueRainCheckClosureResult,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  closureRainChecksAction,
  issueRainCheckAction,
  redeemRainCheckAction,
} from '@/actions/venue-booking.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import { RAIN_CHECK_CONTROL } from '@/lib/venue-rain-check-form';

const SELECT = 'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm';

function errorIn(state: ActionResult<unknown> | undefined, name: string): string | undefined {
  return state === undefined || state.ok
    ? undefined
    : state.fieldErrors.find((error) => error.path === name)?.message;
}

/** What a check is worth, in its own unit. */
function useWorth(): (check: VenueRainCheck, amount: number) => string {
  const t = useTranslations('bookings.rainChecks');
  const locale = useLocale();
  return (check, amount) =>
    check.unit === 'value' && check.currency !== null
      ? formatMoney(amount, check.currency, locale)
      : t(`unitAmount.${check.unit}`, { amount });
}

function NativeSelect({
  name,
  label,
  options,
}: {
  readonly name: string;
  readonly label: string;
  readonly options: readonly { value: string; label: string }[];
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="type-label block">
        {label}
      </label>
      <select id={id} name={name} className={SELECT}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function VenueRainChecksPanel({
  businessId,
  bookingId,
  checks,
  timezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly checks: readonly VenueRainCheck[];
  readonly timezone: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('bookings.rainChecks');
  const locale = useLocale();
  const worth = useWorth();
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    issueRainCheckAction,
    IDLE,
  );
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: timezone,
    }).format(new Date(iso));
  const issued = checks.find((check) => check.bookingId === bookingId);

  return (
    <div className="space-y-6">
      {checks.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="space-y-4" data-testid="venue-rain-checks">
          {checks.map((check) => (
            <li key={check.id} className="space-y-1 border-t border-border pt-3 text-sm">
              <p className="font-medium">
                {t(`kind.${check.kind}`)} · {t(`reason.${check.reason}`)} ·{' '}
                {t(`status.${check.status}`)}
              </p>
              <p>
                {t('worth', {
                  amount: worth(check, check.amount),
                  remaining: worth(check, check.remaining),
                  date: day(check.expiresAt),
                })}
              </p>
              <p className="text-foreground-muted">
                {check.bookingId === bookingId ? t('forThis') : t('forOther')}
              </p>
              {check.restrictions === null ? null : (
                <p className="text-foreground-muted">{check.restrictions}</p>
              )}
              {check.redemptions.length === 0 ? null : (
                <ul className="list-disc pl-5 text-foreground-muted">
                  {check.redemptions.map((used) => (
                    <li key={`${used.bookingId}-${used.redeemedAt}`}>
                      {t(used.bookingId === bookingId ? 'usedHere' : 'usedElsewhere', {
                        amount: worth(check, used.amount),
                        date: day(used.redeemedAt),
                      })}
                    </li>
                  ))}
                </ul>
              )}
              {check.status === 'open' && check.bookingId !== bookingId ? (
                <RedeemForm
                  businessId={businessId}
                  bookingId={bookingId}
                  check={check}
                  csrfField={csrfField}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {issued !== undefined ? null : (
        <form
          action={action}
          onSubmit={submitWithoutReset(action)}
          className="space-y-3"
          data-testid="venue-rain-check-issue"
        >
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="bookingId" value={bookingId} />
          <p className="text-sm text-foreground-muted">{t('issueHint')}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <NativeSelect
              name={RAIN_CHECK_CONTROL.kind}
              label={t('kindLabel')}
              options={VENUE_RAIN_CHECK_KINDS.map((value) => ({
                value,
                label: t(`kind.${value}`),
              }))}
            />
            <NativeSelect
              name={RAIN_CHECK_CONTROL.reason}
              label={t('reasonLabel')}
              options={VENUE_RAIN_CHECK_REASONS.map((value) => ({
                value,
                label: t(`reason.${value}`),
              }))}
            />
            <NativeSelect
              name={RAIN_CHECK_CONTROL.unit}
              label={t('unitLabel')}
              options={VENUE_RAIN_CHECK_UNITS.map((value) => ({
                value,
                label: t(`unit.${value}`),
              }))}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              name={RAIN_CHECK_CONTROL.amount}
              label={t('amount')}
              hint={t('amountHint')}
              inputMode="decimal"
              error={errorIn(state, RAIN_CHECK_CONTROL.amount)}
              required
            />
            <Input
              name={RAIN_CHECK_CONTROL.expires}
              type="date"
              label={t('expires')}
              error={errorIn(state, RAIN_CHECK_CONTROL.expires)}
              required
            />
          </div>
          <Input
            name={RAIN_CHECK_CONTROL.restrictions}
            label={t('restrictions')}
            hint={t('restrictionsHint')}
            maxLength={300}
            error={errorIn(state, RAIN_CHECK_CONTROL.restrictions)}
          />
          <FormMessage state={state} success={t('issued')} />
          <Button type="submit" loading={pending}>
            {t('issue')}
          </Button>
        </form>
      )}
    </div>
  );
}

function RedeemForm({
  businessId,
  bookingId,
  check,
  csrfField,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly check: VenueRainCheck;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('bookings.rainChecks');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    redeemRainCheckAction,
    IDLE,
  );
  return (
    <form
      action={action}
      onSubmit={submitWithoutReset(action)}
      className="flex flex-wrap items-end gap-3 pt-2"
      data-testid="venue-rain-check-redeem"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="rainCheckId" value={check.id} />
      <Input
        name={RAIN_CHECK_CONTROL.amount}
        label={t('redeemAmount')}
        inputMode="decimal"
        error={errorIn(state, RAIN_CHECK_CONTROL.amount)}
        required
      />
      <Button type="submit" variant="secondary" loading={pending}>
        {t('redeem')}
      </Button>
      <FormMessage state={state} success={t('redeemed')} />
    </form>
  );
}

/** A closure: a rain check for every booking standing in the window. */
export function VenueRainCheckClosureForm({
  businessId,
  timezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly timezone: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('bookings.rainChecks');
  const [state, action, pending] = useActionState<
    ActionResult<VenueRainCheckClosureResult> | undefined,
    FormData
  >(closureRainChecksAction, IDLE);
  return (
    <form
      action={action}
      onSubmit={submitWithoutReset(action)}
      className="space-y-3"
      data-testid="venue-rain-check-closure"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <p className="text-sm text-foreground-muted">{t('closureHint', { zone: timezone })}</p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Input
          name={RAIN_CHECK_CONTROL.closureDate}
          type="date"
          label={t('closureDate')}
          error={errorIn(state, RAIN_CHECK_CONTROL.closureDate)}
          required
        />
        <Input
          name={RAIN_CHECK_CONTROL.closureFrom}
          type="time"
          label={t('closureFrom')}
          required
        />
        <Input name={RAIN_CHECK_CONTROL.closureTo} type="time" label={t('closureTo')} required />
        <NativeSelect
          name={RAIN_CHECK_CONTROL.reason}
          label={t('reasonLabel')}
          options={(['closure', 'weather'] as const).map((value) => ({
            value,
            label: t(`reason.${value}`),
          }))}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name={RAIN_CHECK_CONTROL.expires}
          type="date"
          label={t('expires')}
          error={errorIn(state, RAIN_CHECK_CONTROL.expires)}
          required
        />
        <Input
          name={RAIN_CHECK_CONTROL.restrictions}
          label={t('restrictions')}
          hint={t('restrictionsHint')}
          maxLength={300}
        />
      </div>
      {state?.ok === true ? (
        <output className="block text-sm" data-testid="venue-rain-check-closure-result">
          {t('closureDone', {
            issued: state.data.issued.length,
            already: state.data.alreadyIssued,
          })}
        </output>
      ) : (
        <FormMessage state={state} />
      )}
      <Button type="submit" loading={pending}>
        {t('closureSubmit')}
      </Button>
    </form>
  );
}
