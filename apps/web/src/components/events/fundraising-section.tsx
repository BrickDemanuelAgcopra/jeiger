/**
 * A fundraising event's campaign on its page — feature map §14 row 6,
 * "campaign, goal, pledges, donor list, totals" (`RSVP-5`; TASK-103c;
 * ADR-151).
 *
 * A Server Component: the totals bar, the donor list and the donor's own gifts
 * are reads, and only Pledge and Withdraw are forms (`fundraising-forms.tsx`).
 * Donate is a link to `/events/:id/donate`, the card step, which the phone
 * opens too.
 *
 * ## Every figure is `fundraisingTotals`'
 *
 * Raised, the goal's share, donors and pledged arrive on the read, computed
 * by the one function the payout and the organizer's page use (TASK-103b's
 * acceptance), so this page cannot disagree with them. The bar is filled to
 * `fundraisingBarPercent` (full once the goal is passed) while the label says
 * the real percentage.
 *
 * ## What is offered
 *
 * `fundraisingDonorActions` over the read and the **server's** `now`: a page
 * rendered a minute before the deadline does not draw Donate after it.
 * Withdrawing a pledge is offered whatever else is shut — a promise may always
 * be taken back.
 *
 * ## The donor list
 *
 * An anonymous donor's line has no name, for the public and for the organizer
 * alike (q1036); the amount is still shown, because the totals are made of it.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button, FundraisingProgress, formatMoney } from '@jeiger/ui';
import {
  fundraisingBarPercent,
  fundraisingDonorActions,
  type DonorList,
  type FundraisingView,
} from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { PledgeForm, WithdrawPledgeForm } from '@/components/events/fundraising-forms';
import { donateHref, keepPledgeHref, MY_DONATIONS_PATH } from '@/lib/giving-view';

export async function FundraisingSection({
  csrf,
  eventId,
  view,
  donors,
  locale,
  signedIn,
  donated,
  now,
  pagePath,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly view: FundraisingView;
  readonly donors: DonorList | null;
  readonly locale: string;
  readonly signedIn: boolean;
  /** `?donated=1`: the donor is back from the card step. */
  readonly donated: boolean;
  readonly now: Date;
  readonly pagePath: string;
}): Promise<React.JSX.Element | null> {
  const t = await getTranslations('giving.fundraising');
  const { campaign, mine } = view;
  if (campaign === null) return null;

  const money = (minor: number): string => formatMoney(minor, campaign.currency, locale);
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  const { totals } = campaign;
  const actions = fundraisingDonorActions(view, now);
  const pledge = mine?.pledge?.status === 'open' ? mine.pledge : null;
  const facts = [
    t('donors', { n: totals.donorCount }),
    ...(totals.pledgedMinor > 0 ? [t('pledged', { amount: money(totals.pledgedMinor) })] : []),
  ];
  const shown = donors?.items.length ?? 0;
  const more = (donors?.total ?? 0) - shown;

  return (
    <section
      aria-labelledby="fundraising-heading"
      className={glassPanel({ className: 'gap-4' })}
      data-testid="fundraising-section"
    >
      <h2 id="fundraising-heading" className="type-h3">
        {t('heading')}
      </h2>

      {donated ? (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="fundraising-thanks"
        >
          {t('thanks')}
        </output>
      ) : null}

      <FundraisingProgress
        value={fundraisingBarPercent(totals)}
        raised={t('raised', { amount: money(totals.raisedMinor) })}
        goal={t('goal', { amount: money(totals.goalMinor) })}
        percentLabel={
          totals.goalReached
            ? t('percentReached', { n: totals.percent })
            : t('percent', { n: totals.percent })
        }
        facts={facts}
        label={t('barLabel')}
        data-testid="fundraising-totals"
      />

      <p className="text-sm text-foreground-muted" data-testid="fundraising-when">
        {campaign.status === 'cancelled'
          ? t('cancelled')
          : campaign.status === 'closed' || Date.parse(campaign.deadline) <= now.getTime()
            ? t('closed')
            : t('deadline', { date: day(campaign.deadline) })}
      </p>

      {actions.includes('donate') || actions.includes('keepPledge') ? (
        <div className="flex flex-wrap gap-2">
          {actions.includes('donate') ? (
            <Button asChild size="sm" data-testid="fundraising-donate">
              <Link href={donateHref(eventId)}>{t('donate')}</Link>
            </Button>
          ) : null}
          {actions.includes('keepPledge') && pledge !== null ? (
            <Button asChild size="sm" variant="secondary" data-testid="fundraising-keep-pledge">
              <Link href={keepPledgeHref(eventId)}>
                {t('keepPledge', { amount: money(pledge.amountMinor) })}
              </Link>
            </Button>
          ) : null}
        </div>
      ) : null}

      {!signedIn && campaign.status === 'active' ? (
        <p className="text-sm">
          <Link
            href={`/login?next=${encodeURIComponent(pagePath)}`}
            className="underline underline-offset-4"
          >
            {t('signIn')}
          </Link>
        </p>
      ) : null}

      {pledge === null ? null : (
        <div className="flex flex-col gap-2" data-testid="fundraising-my-pledge">
          <p className="text-sm">{t('pledge.yours', { amount: money(pledge.amountMinor) })}</p>
          {actions.includes('withdrawPledge') ? (
            <WithdrawPledgeForm csrf={csrf} eventId={eventId} />
          ) : null}
        </div>
      )}

      {actions.includes('pledge') ? (
        <PledgeForm
          csrf={csrf}
          eventId={eventId}
          currency={campaign.currency}
          deadline={day(campaign.deadline)}
        />
      ) : null}

      {mine === null || mine.donations.length === 0 ? null : (
        <div className="flex flex-col gap-2" data-testid="fundraising-my-gifts">
          <h3 className="type-label">{t('mine.heading')}</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {mine.donations.map((donation) => (
              <li key={donation.id} className="tabular-nums">
                {t('mine.row', {
                  amount: money(donation.amountMinor),
                  status: t(`donationStatus.${donation.status}`),
                })}
              </li>
            ))}
          </ul>
          <Link href={MY_DONATIONS_PATH} className="text-sm underline underline-offset-4">
            {t('myDonations')}
          </Link>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="type-label">{t('donorsHeading')}</h3>
        {donors === null || donors.items.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="fundraising-donors-empty">
            {t('donorsEmpty')}
          </p>
        ) : (
          <>
            <ul className="flex flex-col gap-1 text-sm" data-testid="fundraising-donors">
              {donors.items.map((entry, index) => (
                <li
                  // oxlint-disable-next-line react/no-array-index-key -- a donor line has no id on the wire; the list is ordered and read-only.
                  key={`${entry.at}-${index}`}
                  className="flex justify-between gap-4"
                  data-testid="fundraising-donor"
                >
                  <span>
                    {/*
                     * "Anonymous" is the donor's own choice, said only when they
                     * made it; a name the lookup could not find is "a supporter"
                     * — saying "anonymous" would be a claim.
                     */}
                    {entry.anonymous ? t('anonymous') : (entry.displayName ?? t('supporter'))}
                  </span>
                  <span className="tabular-nums text-foreground-muted">
                    {formatMoney(entry.amountMinor, entry.currency, locale)}
                  </span>
                </li>
              ))}
            </ul>
            {more > 0 ? (
              <p className="text-xs text-foreground-muted">{t('donorsMore', { n: more })}</p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
