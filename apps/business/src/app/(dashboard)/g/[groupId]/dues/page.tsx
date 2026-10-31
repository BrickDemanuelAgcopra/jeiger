/**
 * A group's Dues screen (TASK-103d · `RSVP-5`; feature map §14 row 7
 * "Configure", §28 row 4 "Organizer Money page: dues … paid/unpaid, refunds,
 * payouts"; ADR-150).
 *
 * ## Whose screen
 *
 * `permission.group.dues`, which only the Primary Organizer holds: dues are
 * paid into **one person's** account (q1027). The summary is theirs alone, and
 * so is every control on it.
 *
 * ## Every figure is the API's
 *
 * Collected (after refunds, never the `dues_fee`), the fee members paid on
 * top, refunded, unpaid, paid out and awaiting payout come from
 * `GET …/dues/manage` exactly as the API worked them out. This page adds
 * nothing up: a second sum here would be a second definition of "collected".
 *
 * ## A control appears exactly where the press would be taken
 *
 * - The plan form is drawn from `GET …/dues/manage/rules` — the intervals and
 *   trial length the write accepts for this organizer, and **only once payouts
 *   are set up**, because the write refuses until there is somewhere to send
 *   the money. Until then the screen offers the payout step instead (q1050).
 * - Changing the plan, waiving and refunding carry `@Requires('group.dues')`,
 *   so they are drawn on `can('group.dues')` and worded by its step (never a
 *   plan name). The figures and lists are not gated: an organizer whose plan
 *   lapsed can still see who paid.
 * - Waive is `duesWaiveKind` and refund `duesChargeRefundable` — the rules the
 *   services apply under their row locks, read from this summary.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import {
  duesChargeRefundable,
  duesWaiveKind,
  gateOutcome,
  LIVE_MEMBER_DUES_STATUSES,
  MEMBER_DUES_STATUSES,
  type DuesChargeStatus,
  type MemberDuesStatus,
} from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import {
  DuesPlanForm,
  MyPayoutsForm,
  RefundDuesForm,
  RetireDuesPlanForm,
  WaiveDuesForm,
} from '@/components/groups/dues-forms';
import { gateGroup } from '@/components/groups/group-gate';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { canForGroup } from '@/lib/server/can';
import { duesRulesOf, duesSummaryOf, myPayoutAccount } from '@/lib/server/dues';
import { groupDetail } from '@/lib/server/groups';

const DUES = 'permission.group.dues';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.dues');
  return { title: t('title') };
}

type Tone = 'neutral' | 'success' | 'warning' | 'danger';

function memberTone(status: MemberDuesStatus): Tone {
  if (status === 'active' || status === 'trialing') return 'success';
  if (status === 'past_due' || status === 'pending') return 'warning';
  if (status === 'lapsed') return 'danger';
  return 'neutral';
}

function chargeTone(status: DuesChargeStatus): Tone {
  if (status === 'paid') return 'success';
  if (status === 'open') return 'warning';
  if (status === 'disputed' || status === 'charged_back') return 'danger';
  return 'neutral';
}

export default async function GroupDuesPage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, DUES);
  if (!gate.ok) return gate.page;

  const [t, locale, summary, rules, decision, detail, account] = await Promise.all([
    getTranslations('groups.dues'),
    getLocale(),
    duesSummaryOf(groupId),
    duesRulesOf(groupId),
    canForGroup(groupId, 'group.dues'),
    groupDetail(groupId),
    myPayoutAccount(),
  ]);
  const outcome = gateOutcome(decision);

  if (!summary.ok) {
    return (
      <>
        <PageHeader title={t('title')} description={t('subtitle')} />
        <ReadNotice reason={summary.reason} />
      </>
    );
  }
  const data = summary.data;
  const currency =
    data.currency ?? data.plan?.currency ?? (detail.ok ? detail.data.currency : 'USD');
  const money = (minor: number): string => formatMoney(minor, currency, locale);
  const date = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));
  const nameOf = (name: string | null): string => name ?? t('members.someone');
  const live = data.plan?.status === 'active' ? data.plan : null;
  const paying = LIVE_MEMBER_DUES_STATUSES.reduce((sum, status) => sum + data.counts[status], 0);
  const csrf = <CsrfField />;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('figures.heading')}>
        <dl
          className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm"
          data-testid="dues-figures"
        >
          <dt>{t('figures.collected')}</dt>
          <dd className="tabular-nums" data-testid="dues-collected">
            {money(data.collectedMinor)}
          </dd>
          <dt>{t('figures.unpaid')}</dt>
          <dd className="tabular-nums" data-testid="dues-unpaid">
            {money(data.unpaidMinor)}
          </dd>
          <dt>{t('figures.refunded')}</dt>
          <dd className="tabular-nums">{money(data.refundedMinor)}</dd>
          <dt>{t('figures.paidOut')}</dt>
          <dd className="tabular-nums" data-testid="dues-paid-out">
            {money(data.paidOutMinor)}
          </dd>
          <dt>{t('figures.awaitingPayout')}</dt>
          <dd className="tabular-nums" data-testid="dues-awaiting">
            {money(data.awaitingPayoutMinor)}
          </dd>
          <dt>{t('figures.fee')}</dt>
          <dd className="tabular-nums">{money(data.feeMinor)}</dd>
        </dl>
        <p className="pt-2 text-sm text-foreground-muted">{t('figures.feeHint')}</p>
        <ul className="flex flex-wrap gap-2 pt-3" aria-label={t('counts.heading')}>
          {MEMBER_DUES_STATUSES.filter((status) => data.counts[status] > 0).map((status) => (
            <li key={status}>
              <Badge tone={memberTone(status)} data-testid={`dues-count-${status}`}>
                {t('counts.line', { status: t(`status.${status}`), n: data.counts[status] })}
              </Badge>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={t('plan.heading')}>
        <p className="text-sm" data-testid="dues-plan">
          {live === null
            ? data.plan === null
              ? t('plan.none')
              : t('plan.retired')
            : t('plan.current', {
                amount: formatMoney(live.amountMinor, live.currency, locale),
                interval: t(`per.${live.interval}`),
              })}
          {live !== null && live.trialDays > 0
            ? ` · ${t('plan.trial', { days: live.trialDays })}`
            : ''}
        </p>

        {outcome !== 'allow' ? (
          <p className="pt-3 text-sm text-foreground-muted" data-testid="dues-refused">
            {/* Worded by can()'s outcome, never by a plan name (PRD §5.3). */}
            {outcome === 'upgrade' ? t('plan.notIncluded') : t('plan.unavailable')}
          </p>
        ) : !rules.ok ? (
          <ReadNotice reason={rules.reason} />
        ) : !rules.data.payoutsReady ? (
          <section
            aria-labelledby="dues-payouts"
            className="mt-3 space-y-2 rounded-md border border-border p-4"
            data-testid="dues-payouts"
          >
            <h3 id="dues-payouts" className="type-title-sm">
              {t('payouts.heading')}
            </h3>
            <p className="text-sm text-foreground-muted">
              {account.ok && account.data !== null ? t('payouts.started') : t('payouts.needed')}
            </p>
            {account.ok && account.data !== null && account.data.currentlyDue.length > 0 ? (
              <ul className="text-sm text-foreground-muted">
                {account.data.currentlyDue.map((item) => (
                  <li key={item} className="font-mono text-xs">
                    {item}
                  </li>
                ))}
              </ul>
            ) : null}
            <MyPayoutsForm
              groupId={groupId}
              csrfField={csrf}
              started={account.ok && account.data !== null}
            />
          </section>
        ) : (
          <div className="mt-3 space-y-4">
            <DuesPlanForm
              groupId={groupId}
              csrfField={csrf}
              plan={data.plan}
              rules={rules.data}
              currencyLocked={live !== null && paying > 0}
              defaultCurrency={currency}
            />
            {live === null ? null : <RetireDuesPlanForm groupId={groupId} csrfField={csrf} />}
          </div>
        )}
      </Panel>

      <Panel title={t('members.heading')}>
        {data.members.length === 0 ? (
          <EmptyNotice>{t('members.empty')}</EmptyNotice>
        ) : (
          <ul className="space-y-3" data-testid="dues-members">
            {data.members.map((row) => {
              const kind = outcome === 'allow' ? duesWaiveKind(row) : null;
              return (
                <li
                  key={row.duesId}
                  className="space-y-2 rounded-md border border-border p-3"
                  data-testid="dues-member"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex-1 font-medium">{nameOf(row.memberName)}</span>
                    <Badge tone={memberTone(row.status)} data-testid="dues-member-status">
                      {t(`status.${row.status}`)}
                    </Badge>
                  </div>
                  <p className="text-sm text-foreground-muted">
                    {[
                      row.paidThrough === null
                        ? null
                        : t('members.paidThrough', { date: date(row.paidThrough) }),
                      row.cancelAtPeriodEnd
                        ? t('members.ending')
                        : row.nextChargeAt === null
                          ? null
                          : t('members.nextCharge', { date: date(row.nextChargeAt) }),
                      row.unpaidMinor === 0
                        ? null
                        : t('members.unpaid', { amount: money(row.unpaidMinor) }),
                    ]
                      .filter((part) => part !== null)
                      .join(' · ')}
                  </p>
                  {kind === null ? null : (
                    <WaiveDuesForm
                      groupId={groupId}
                      csrfField={csrf}
                      duesId={row.duesId}
                      kind={kind}
                      memberName={nameOf(row.memberName)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title={t('charges.heading')}>
        {data.charges.length === 0 ? (
          <EmptyNotice>{t('charges.empty')}</EmptyNotice>
        ) : (
          <ul className="space-y-3" data-testid="dues-charges">
            {data.charges.map((charge) => (
              <li
                key={charge.id}
                className="space-y-2 rounded-md border border-border p-3"
                data-testid="dues-charge"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex-1 font-medium">{nameOf(charge.memberName)}</span>
                  <Badge tone={chargeTone(charge.status)} data-testid="dues-charge-status">
                    {t(`chargeStatus.${charge.status}`)}
                  </Badge>
                </div>
                <p className="text-sm text-foreground-muted tabular-nums">
                  {[
                    t('charges.period', {
                      from: date(charge.periodStart),
                      to: date(charge.periodEnd),
                    }),
                    formatMoney(charge.amountMinor, charge.currency, locale),
                    charge.feeMinor === 0
                      ? null
                      : t('charges.fee', {
                          amount: formatMoney(charge.feeMinor, charge.currency, locale),
                        }),
                    charge.refundedMinor === 0
                      ? null
                      : t('charges.refunded', {
                          amount: formatMoney(charge.refundedMinor, charge.currency, locale),
                        }),
                  ]
                    .filter((part) => part !== null)
                    .join(' · ')}
                </p>
                {charge.status === 'paid' ||
                charge.status === 'disputed' ||
                charge.payoutStatus !== 'none' ? (
                  <p className="text-sm" data-testid="dues-charge-payout">
                    {charge.payoutStatus === 'paid' && charge.paidOutAt !== null
                      ? t('charges.payout.paid', { date: date(charge.paidOutAt) })
                      : charge.payoutStatus === 'none' && charge.payoutDueAt !== null
                        ? t('charges.payout.due', { date: date(charge.payoutDueAt) })
                        : t(`charges.payout.${charge.payoutStatus}`)}
                  </p>
                ) : null}
                {outcome === 'allow' && duesChargeRefundable(charge) ? (
                  <RefundDuesForm
                    groupId={groupId}
                    csrfField={csrf}
                    chargeId={charge.id}
                    memberName={nameOf(charge.memberName)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
