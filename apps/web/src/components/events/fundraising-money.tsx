'use client';

/**
 * The organizer Money page's donations half (`RSVP-5`; TASK-103d; feature
 * map §14 row 6 "Enable", §28 row 4; ADR-151).
 *
 * ## Every figure is the API's
 *
 * Raised, pledged and the donor count are `fundraisingTotals` (the one
 * definition, P103b); the fee, refunded, charged back and pending are the
 * same pass. The fee is said apart and said to be JEIGER's: a donation's fee
 * is charged **on top** of the gift (q1035), so the organizer is paid the
 * whole gift and nothing is taken out of it.
 *
 * ## The payout is a figure or a reason, never £0.00
 *
 * The campaign is paid out **once**, after it closes (q1038). Until then the
 * amount is a dash with `blockedReason` beside it — "nothing is owed yet" and
 * "£0.00 is owed" are different facts (the P85e rule). `no_payout_account`
 * comes with the step that fixes it (q1050).
 *
 * ## A control appears exactly where the press would be taken
 *
 * Editing and closing come from `fundraisingOrganizerActions`, refunding
 * from `donationRefundable` — the rules the campaign service applies under
 * its lock, read from this summary. An anonymous donor has no name here
 * either (q1036): "Anonymous" when they asked, "A supporter" when the lookup
 * found none (q1046).
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button, FundraisingProgress, Input, formatMoney } from '@jeiger/ui';
import {
  donationRefundable,
  fundraisingBarPercent,
  fundraisingOrganizerActions,
  giftAmountText,
  isoToZonedLocal,
  type DonationStatus,
  type FundraisingSummary,
} from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import type { ActionResult } from '@/actions/action-result';
import {
  closeCampaign,
  refundDonation,
  saveCampaign,
  startMyPayouts,
} from '@/actions/giving-manage.actions';
import { EventFields } from '@/components/events/event-fields';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

type Tone = 'neutral' | 'success' | 'warning' | 'danger';

function donationTone(status: DonationStatus): Tone {
  if (status === 'paid') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'disputed' || status === 'charged_back') return 'danger';
  return 'neutral';
}

export function FundraisingMoney({
  csrf,
  eventId,
  summary,
  zone,
  locale,
  defaultCurrency,
}: {
  readonly csrf: string;
  readonly eventId: string;
  /** `null`: a fundraising event whose campaign nobody has started. */
  readonly summary: FundraisingSummary | null;
  /** The event's own IANA zone — the deadline is its wall clock. */
  readonly zone: string;
  readonly locale: string;
  readonly defaultCurrency: string;
}): React.JSX.Element {
  const t = useTranslations('settlements.event.donations');
  const tf = useTranslations('giving.fundraising');

  if (summary === null) {
    return (
      <section aria-labelledby="donation-money" className={glassPanel({ className: 'gap-3' })}>
        <h2 id="donation-money" className="type-h3">
          {t('heading')}
        </h2>
        <p className="text-sm text-foreground-muted" data-testid="campaign-none">
          {t('none')}
        </p>
        <CampaignForm
          csrf={csrf}
          eventId={eventId}
          zone={zone}
          summary={null}
          defaultCurrency={defaultCurrency}
          currencyLocked={false}
        />
      </section>
    );
  }

  const { campaign, payout } = summary;
  const { totals, currency } = campaign;
  const money = (minor: number): string => formatMoney(minor, currency, locale);
  const date = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: zone,
    }).format(new Date(iso));
  const actions = fundraisingOrganizerActions(summary);
  const nameOf = (anonymous: boolean, name: string | null): string =>
    anonymous ? tf('anonymous') : (name ?? tf('supporter'));

  return (
    <section aria-labelledby="donation-money" className={glassPanel({ className: 'gap-4' })}>
      <h2 id="donation-money" className="type-h3">
        {t('heading')}
      </h2>

      <FundraisingProgress
        value={fundraisingBarPercent(totals)}
        raised={tf('raised', { amount: money(totals.raisedMinor) })}
        goal={tf('goal', { amount: money(totals.goalMinor) })}
        percentLabel={
          totals.goalReached
            ? tf('percentReached', { n: totals.percent })
            : tf('percent', { n: totals.percent })
        }
        label={tf('barLabel')}
        data-testid="campaign-totals"
      />

      <dl
        className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm"
        data-testid="donation-figures"
      >
        <dt>{t('status')}</dt>
        <dd>
          <Badge data-testid="campaign-status">{t(`campaignStatus.${campaign.status}`)}</Badge>
        </dd>
        <dt>{t('deadline')}</dt>
        <dd>{date(campaign.deadline)}</dd>
        <dt>{t('raised')}</dt>
        <dd className="tabular-nums" data-testid="donation-raised">
          {money(totals.raisedMinor)}
        </dd>
        <dt>{t('donors')}</dt>
        <dd className="tabular-nums">{totals.donorCount}</dd>
        <dt>{t('pledged')}</dt>
        <dd className="tabular-nums" data-testid="donation-pledged">
          {money(totals.pledgedMinor)}
        </dd>
        {summary.pendingMinor === 0 ? null : (
          <>
            <dt>{t('pending')}</dt>
            <dd className="tabular-nums">{money(summary.pendingMinor)}</dd>
          </>
        )}
        {summary.refundedMinor === 0 ? null : (
          <>
            <dt>{t('refunded')}</dt>
            <dd className="tabular-nums" data-testid="donation-refunded">
              {money(summary.refundedMinor)}
            </dd>
          </>
        )}
        {summary.chargedBackMinor === 0 ? null : (
          <>
            <dt>{t('chargedBack')}</dt>
            <dd className="tabular-nums">{money(summary.chargedBackMinor)}</dd>
          </>
        )}
        <dt>{t('fee')}</dt>
        <dd className="tabular-nums">{money(summary.feeMinor)}</dd>
        <dt>{t('payout')}</dt>
        <dd className="tabular-nums" data-testid="donation-payout">
          {payout.amountMinor === null ? (
            <>
              <span aria-hidden="true">—</span>
              <span className="ml-2 text-foreground-muted">
                {t(`payoutBlocked.${payout.blockedReason ?? 'nothing_owed'}`)}
              </span>
            </>
          ) : (
            <>
              {money(payout.amountMinor)}
              <span className="ml-2 text-foreground-muted">
                {payout.paidOutAt !== null
                  ? t('payoutPaid', { date: date(payout.paidOutAt) })
                  : payout.dueAt !== null
                    ? t('payoutDue', { date: date(payout.dueAt) })
                    : t(`payoutStatus.${payout.status}`)}
              </span>
            </>
          )}
        </dd>
      </dl>
      <p className="type-body-sm text-foreground-muted">{t('feeHint')}</p>

      {payout.blockedReason === 'no_payout_account' ? <PayoutsForm csrf={csrf} /> : null}

      {actions.edit ? (
        <CampaignForm
          csrf={csrf}
          eventId={eventId}
          zone={zone}
          summary={summary}
          defaultCurrency={currency}
          currencyLocked={actions.currencyLocked}
        />
      ) : null}
      {actions.close ? <CloseForm csrf={csrf} eventId={eventId} /> : null}

      <h3 className="type-label">{t('donationsHeading')}</h3>
      {summary.donations.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="donations-empty">
          {t('noDonations')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="donation-rows">
          {summary.donations.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3"
              data-testid="donation-row"
            >
              <span className="flex flex-col">
                <span className="font-medium">{nameOf(row.anonymous, row.donorName)}</span>
                <span className="type-body-sm text-foreground-muted tabular-nums">
                  {money(row.amountMinor)}
                  {row.feeMinor === 0 ? '' : ` · ${t('feeLine', { amount: money(row.feeMinor) })}`}
                  {row.refundedMinor === 0
                    ? ''
                    : ` · ${t('refundedLine', { amount: money(row.refundedMinor) })}`}
                </span>
              </span>
              <Badge tone={donationTone(row.status)} data-testid="donation-status">
                {tf(`donationStatus.${row.status}`)}
              </Badge>
              {donationRefundable(row, payout) ? (
                <RefundForm
                  csrf={csrf}
                  eventId={eventId}
                  donationId={row.id}
                  name={nameOf(row.anonymous, row.donorName)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <h3 className="type-label">{t('pledgesHeading')}</h3>
      {summary.pledges.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('noPledges')}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="pledge-rows">
          {summary.pledges.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3"
            >
              <span className="flex flex-col">
                <span className="font-medium">{nameOf(row.anonymous, row.pledgerName)}</span>
                <span className="type-body-sm text-foreground-muted tabular-nums">
                  {money(row.amountMinor)}
                </span>
              </span>
              <Badge>{t(`pledgeStatus.${row.status}`)}</Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  if (result === undefined || result.ok) return null;
  return <FormError result={result} />;
}

function CampaignForm({
  csrf,
  eventId,
  zone,
  summary,
  defaultCurrency,
  currencyLocked,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly zone: string;
  readonly summary: FundraisingSummary | null;
  readonly defaultCurrency: string;
  readonly currencyLocked: boolean;
}): React.JSX.Element {
  const t = useTranslations('settlements.event.donations');
  const {
    result,
    pending,
    formProps: actionForm,
  } = useKeptForm(saveCampaign, { resetOnSuccess: true });
  const campaign = summary?.campaign ?? null;
  const currency = campaign?.currency ?? defaultCurrency;
  const local = campaign === null ? undefined : isoToZonedLocal(campaign.deadline, zone);
  return (
    <form
      {...actionForm}
      aria-label={campaign === null ? t('start') : t('edit')}
      className="grid max-w-xl gap-3 sm:grid-cols-2"
      data-testid="campaign-form"
    >
      <EventFields csrf={csrf} eventId={eventId} />
      <Input
        name="goal"
        label={t('goal')}
        inputMode="decimal"
        required
        defaultValue={campaign === null ? '' : giftAmountText(campaign.goalMinor, currency)}
      />
      {currencyLocked ? (
        <>
          <input type="hidden" name="currency" value={currency} />
          <p
            className="self-end text-sm text-foreground-muted"
            data-testid="campaign-currency-locked"
          >
            {t('currencyLocked', { currency })}
          </p>
        </>
      ) : (
        <Input
          name="currency"
          label={t('currency')}
          required
          maxLength={3}
          pattern="[A-Za-z]{3}"
          defaultValue={currency}
        />
      )}
      <Input
        name="deadlineDate"
        type="date"
        label={t('deadlineDate', { zone })}
        required
        defaultValue={local?.date ?? ''}
      />
      <Input
        name="deadlineTime"
        type="time"
        label={t('deadlineTime')}
        defaultValue={local?.time ?? '23:59'}
      />
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Button type="submit" loading={pending} className="self-start">
          {campaign === null ? t('start') : t('edit')}
        </Button>
        {result?.ok === true ? (
          <output className="text-sm text-success">{t('saved')}</output>
        ) : (
          <Refusal result={result} />
        )}
      </div>
    </form>
  );
}

function CloseForm({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  const t = useTranslations('settlements.event.donations');
  const [result, action, pending] = useActionState(closeCampaign, undefined);
  return (
    <form action={action} className="flex flex-col gap-2" aria-label={t('close')}>
      <EventFields csrf={csrf} eventId={eventId} />
      <p className="text-sm text-foreground-muted">{t('closeHint')}</p>
      <Button type="submit" variant="secondary" loading={pending} className="self-start">
        {t('close')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

function RefundForm({
  csrf,
  eventId,
  donationId,
  name,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly donationId: string;
  readonly name: string;
}): React.JSX.Element {
  const t = useTranslations('settlements.event.donations');
  const {
    result,
    pending,
    formProps: actionForm,
  } = useKeptForm(refundDonation, { resetOnSuccess: true });
  return (
    <form
      {...actionForm}
      aria-label={t('refundLabel', { name })}
      className="flex basis-full flex-wrap items-end gap-2"
    >
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="donationId" value={donationId} />
      <Input name="reason" label={t('reason')} required maxLength={200} />
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        loading={pending}
        data-testid="donation-refund"
      >
        {t('refund')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

/**
 * Opening the caller's own payout account. `needed` replaces the sentence that
 * says why — TASK-222's Send asks it for a venueless Meetup's organizer.
 */
export function PayoutsForm({
  csrf,
  needed,
}: {
  readonly csrf: string;
  readonly needed?: string;
}): React.JSX.Element {
  const t = useTranslations('settlements.event.donations.payouts');
  const {
    result,
    pending,
    formProps: actionForm,
  } = useKeptForm(startMyPayouts, { resetOnSuccess: true });
  return (
    <form
      {...actionForm}
      aria-label={t('heading')}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      data-testid="donation-payouts"
    >
      <CsrfField token={csrf} />
      <p className="text-sm">{needed ?? t('needed')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <Input name="country" label={t('country')} required maxLength={2} pattern="[A-Za-z]{2}" />
        <Button type="submit" variant="secondary" loading={pending}>
          {t('start')}
        </Button>
      </div>
      {result?.ok === true ? (
        <a
          className="text-link underline underline-offset-2"
          href={result.data.onboardingUrl}
          rel="noreferrer"
        >
          {t('follow')}
        </a>
      ) : (
        <Refusal result={result} />
      )}
    </form>
  );
}
