'use client';

/**
 * A venue's quote on a request — TASK-243e (`RST-4`, `RST-6`, `RST-7`;
 * ADR-181 §4).
 *
 * For an outing or a party the venue answers with a quote rather than a bare
 * Accept: priced lines (a function room may carry its own time beside the
 * lanes or the course), a deposit and when it is due, the balance and final
 * headcount dates, a cancellation schedule and how long the quote stands. The
 * organizer accepting it accepts the booking; a new quote replaces the last.
 *
 * TASK-243l: a golf outing may be quoted as a shotgun start — the round and the
 * groups per starting hole; accepting it closes the tee sheet for the round.
 */

import { useActionState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, formatMoney, Input, Select } from '@jeiger/ui';
import type { VenueQuote } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { sendQuoteAction } from '@/actions/venue-booking.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import {
  QUOTE_CONTROL,
  QUOTE_LINE_ROWS,
  QUOTE_STEP_ROWS,
  SHOTGUN_HOLES,
} from '@/lib/venue-quote-form';

export function VenueQuotePanel({
  businessId,
  bookingId,
  quote,
  open,
  timezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly quote: VenueQuote | null;
  /** The request is still waiting for an answer, so a quote may be sent. */
  readonly open: boolean;
  readonly timezone: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('bookings.quote');
  const locale = useLocale();
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    sendQuoteAction,
    IDLE,
  );
  const errorOf = (name: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((error) => error.path === name)?.message;
  const money = (minor: number): string =>
    quote === null ? String(minor) : formatMoney(minor, quote.currency, locale);
  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: timezone,
    }).format(new Date(iso));

  return (
    <div className="space-y-6">
      {quote === null ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <section className="space-y-1 text-sm" data-testid="venue-quote-latest">
          <p className="font-medium">
            {t(`status.${quote.expired ? 'expired' : quote.status}`, {
              total: money(quote.totalMinor),
            })}
          </p>
          <ul className="list-disc pl-5">
            {quote.lines.map((line, index) => (
              <li key={`${line.label}-${String(index)}`}>
                {t('lineSummary', {
                  quantity: line.quantity,
                  label: line.label,
                  amount: money(line.quantity * line.unitPriceMinor),
                })}
              </li>
            ))}
          </ul>
          {quote.shotgun == null ? null : (
            <p data-testid="venue-quote-shotgun">
              {t('shotgunSummary', {
                holes: quote.shotgun.holes,
                starts: quote.shotgun.starts
                  .map((start) => t('shotgunStart', { hole: start.hole, groups: start.groups }))
                  .join(', '),
              })}
            </p>
          )}
          <p>
            {quote.depositMinor > 0
              ? t('depositSummary', { deposit: money(quote.depositMinor) })
              : t('wholeSummary')}
          </p>
          <p className="text-foreground-muted">
            {t('expiresSummary', { date: when(quote.expiresAt) })}
          </p>
        </section>
      )}

      {!open ? null : (
        <form
          action={action}
          onSubmit={submitWithoutReset(action)}
          className="space-y-4"
          data-testid="venue-quote-form"
        >
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="bookingId" value={bookingId} />
          <p className="text-sm text-foreground-muted">{t('hint', { zone: timezone })}</p>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">{t('lines')}</legend>
            {Array.from({ length: QUOTE_LINE_ROWS }, (_, row) => (
              <div
                key={row}
                className="grid items-end gap-3 border-t border-border pt-3 sm:grid-cols-6"
              >
                <Input
                  name={QUOTE_CONTROL.lineLabel(row)}
                  label={t('lineLabel')}
                  maxLength={80}
                  error={errorOf(QUOTE_CONTROL.lineLabel(row))}
                  containerClassName="sm:col-span-2"
                />
                <Input
                  name={QUOTE_CONTROL.lineQuantity(row)}
                  type="number"
                  min={1}
                  max={999}
                  label={t('lineQuantity')}
                  defaultValue={1}
                  error={errorOf(QUOTE_CONTROL.lineQuantity(row))}
                />
                <Input
                  name={QUOTE_CONTROL.linePrice(row)}
                  label={t('linePrice')}
                  inputMode="decimal"
                  error={errorOf(QUOTE_CONTROL.linePrice(row))}
                />
                <Input
                  name={QUOTE_CONTROL.lineDate(row)}
                  type="date"
                  label={t('lineDate')}
                  hint={t('lineDateHint')}
                  error={errorOf(QUOTE_CONTROL.lineDate(row))}
                />
                <div className="grid grid-cols-2 gap-2">
                  <Input name={QUOTE_CONTROL.lineFrom(row)} type="time" label={t('lineFrom')} />
                  <Input name={QUOTE_CONTROL.lineTo(row)} type="time" label={t('lineTo')} />
                </div>
              </div>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-4">
            <Input
              name={QUOTE_CONTROL.deposit}
              label={t('deposit')}
              hint={t('depositHint')}
              inputMode="decimal"
              error={errorOf(QUOTE_CONTROL.deposit)}
            />
            <Input
              name={QUOTE_CONTROL.depositDue}
              type="date"
              label={t('depositDue')}
              error={errorOf(QUOTE_CONTROL.depositDue)}
            />
            <Input
              name={QUOTE_CONTROL.balanceDue}
              type="date"
              label={t('balanceDue')}
              error={errorOf(QUOTE_CONTROL.balanceDue)}
            />
            <Input
              name={QUOTE_CONTROL.headcountDue}
              type="date"
              label={t('headcountDue')}
              error={errorOf(QUOTE_CONTROL.headcountDue)}
            />
          </div>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">{t('cancellation')}</legend>
            <p className="text-xs text-foreground-muted">{t('cancellationHint')}</p>
            {Array.from({ length: QUOTE_STEP_ROWS }, (_, row) => (
              <div key={row} className="grid gap-3 sm:grid-cols-2">
                <Input
                  name={QUOTE_CONTROL.stepDays(row)}
                  type="number"
                  min={0}
                  max={365}
                  label={t('stepDays')}
                  error={errorOf(QUOTE_CONTROL.stepDays(row))}
                />
                <Input
                  name={QUOTE_CONTROL.stepPercent(row)}
                  type="number"
                  min={0}
                  max={100}
                  label={t('stepPercent')}
                  error={errorOf(QUOTE_CONTROL.stepPercent(row))}
                />
              </div>
            ))}
          </fieldset>
          <fieldset className="space-y-3" data-testid="venue-quote-shotgun-form">
            <legend className="text-sm font-medium">{t('shotgun')}</legend>
            <p className="text-xs text-foreground-muted">{t('shotgunHint')}</p>
            <Select
              name={QUOTE_CONTROL.shotgunHoles}
              label={t('shotgunHoles')}
              defaultValue=""
              hint={errorOf(QUOTE_CONTROL.shotgunHoles)}
              options={[
                { value: '', label: t('shotgunNone') },
                { value: '9', label: t('shotgunNine') },
                { value: '18', label: t('shotgunEighteen') },
              ]}
            />
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
              {SHOTGUN_HOLES.map((hole) => (
                <Input
                  key={hole}
                  name={QUOTE_CONTROL.shotgunGroups(hole)}
                  type="number"
                  min={0}
                  max={3}
                  label={t('shotgunHole', { hole })}
                />
              ))}
            </div>
          </fieldset>
          <Input
            name={QUOTE_CONTROL.expires}
            type="date"
            label={t('expires')}
            error={errorOf(QUOTE_CONTROL.expires)}
            required
          />
          <label className="block space-y-1.5">
            <span className="type-label block">{t('note')}</span>
            <textarea
              name={QUOTE_CONTROL.note}
              rows={2}
              maxLength={500}
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
            />
          </label>
          <FormMessage state={state} success={t('sent')} />
          <Button type="submit" loading={pending}>
            {quote?.status === 'sent' ? t('replace') : t('send')}
          </Button>
        </form>
      )}
    </div>
  );
}
