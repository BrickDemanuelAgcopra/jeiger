/**
 * Money ▸ Gifts (P76 · TASK-076b · `HOME-5`; feature map §6 "Gift CRUD, gift
 * policies, redemption, refund, visualization", §39 "breakage accounting",
 * §40 Money ▸ Gifts; ADR-084).
 *
 * Every gift with its money: what the buyer paid (price + gift fee), JEIGER's
 * commission and the business's payout, where the payout stands, and any
 * breakage. The totals line is GMV and breakage **per currency** — adding
 * pounds to euros is not a total.
 *
 * ## Which controls, for whom
 *
 * `permission.finance.manage` reads the page (the finance console's read
 * permission, ADR-033) and retries a failed payout; `permission.refund.issue`
 * refunds. Neither is a new permission, and nothing here edits a gift's
 * *rules*: the limits, refund policy and breakage policy are `gift.*` config
 * rows, edited in Central Settings and named below rather than restated.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import {
  ADMIN_VOUCHER_VIEWS,
  AdminVoucherViewSchema,
  GIFT_STATUSES,
  GiftStatusSchema,
  giftAwaitsRefund,
  type AdminGift,
  type AdminVoucher,
  type AdminVoucherView,
} from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { RefundGiftButton, RetryPayoutButton } from '@/components/money/gift-controls';
import {
  RefundVoucherButton,
  RetryVoucherPayoutsButton,
  VoucherRefundRequestDecision,
} from '@/components/money/voucher-controls';
import { VoucherOfferDecision } from '@/components/money/voucher-offer-decision';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { adminGifts, soldVouchers, voucherOffersInReview } from '@/lib/server/gifts';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Gifts' };

const GIFT_KEYS = [
  'gift.expiry_days',
  'gift.limits',
  'gift.refund_rules',
  'gift.breakage_policy',
  'gift.dispute_report_reason',
] as const;

/** TASK-338 · the sold-voucher views, in the API's own vocabulary; the label is the console's. */
const VOUCHER_VIEW_LABELS = {
  refund_requests: 'refund requests',
  money_owed: 'money owed',
  held: 'held by a dispute',
  recent: 'newest',
} as const satisfies Record<AdminVoucherView, string>;

const VOUCHER_VIEW_EMPTY = {
  refund_requests: 'No buyer is waiting for an answer.',
  money_owed: 'No transfer and no refund is waiting to go out.',
  held: 'No voucher is held.',
  recent: 'No voucher has been sold.',
} as const satisfies Record<AdminVoucherView, string>;

export default async function GiftsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const status = GiftStatusSchema.safeParse(query['status']);
  // A hand-edited address reads as the default view, never as an error.
  const asked = AdminVoucherViewSchema.safeParse(query['vouchers']);
  const voucherView: AdminVoucherView = asked.success ? asked.data : 'refund_requests';
  const [session, gifts, offers, vouchers] = await Promise.all([
    currentSession(),
    adminGifts(status.success ? { status: status.data } : {}),
    // TASK-338 · merchant vouchers are sold on the gift plumbing; their review queue lives here.
    voucherOffersInReview(),
    soldVouchers(voucherView),
  ]);
  const canRefund = session !== undefined && can(session, 'permission.refund.issue');
  const canRetry = session !== undefined && can(session, 'permission.finance.manage');

  return (
    <>
      <PageHeader
        title="Gifts"
        description="Every gift bought with Gift this: what was charged, what the business is paid, where the payout stands, and what expired unredeemed."
      />

      <nav aria-label="Filter by status" className="flex flex-wrap gap-2 text-sm">
        <Link
          href={'/money/gifts' as Route}
          className="text-link underline-offset-2 hover:underline"
        >
          all
        </Link>
        {GIFT_STATUSES.map((value) => (
          <Link
            key={value}
            href={`/money/gifts?status=${value}` as Route}
            aria-current={status.success && status.data === value ? 'page' : undefined}
            className="text-link underline-offset-2 hover:underline aria-[current=page]:font-semibold"
          >
            {value}
          </Link>
        ))}
      </nav>

      {gifts.ok ? (
        <>
          <Panel
            title="Totals"
            description="Per currency, over the gifts listed. GMV counts paid gifts; breakage is what expiry kept under the retain policy."
          >
            {gifts.data.totals.length === 0 ? (
              <p className="text-sm text-foreground-muted">No gifts yet.</p>
            ) : (
              <dl
                className="grid grid-cols-[auto_1fr_1fr_1fr] gap-x-6 gap-y-1 text-sm"
                data-testid="gift-totals"
              >
                {gifts.data.totals.map((line) => (
                  <div key={line.currency} className="contents">
                    <dt className="font-mono">{line.currency}</dt>
                    <dd>{`${line.count} gifts`}</dd>
                    <dd>{`GMV ${formatMoney(line.gmv, line.currency)}`}</dd>
                    <dd>{`Breakage ${formatMoney(line.breakage, line.currency)}`}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Panel>

          <Panel title="Gifts" description={`${gifts.data.total} in all; the newest 100 shown.`}>
            <DataTable
              caption="Gifts, newest first: product and business, status, what was charged, the payout and its state, breakage, and the refund or payout control when you hold its permission."
              empty="No gifts match."
              columns={[
                { key: 'product', header: 'Product' },
                { key: 'status', header: 'Status' },
                { key: 'charged', header: 'Charged', numeric: true },
                { key: 'payout', header: 'Payout', numeric: true },
                { key: 'payoutStatus', header: 'Payout state' },
                { key: 'refund', header: 'Refund' },
                { key: 'region', header: 'Region', mono: true },
                { key: 'actions', header: 'Actions' },
              ]}
              rows={gifts.data.items.map((gift) => ({
                key: gift.id,
                cells: {
                  product: (
                    <span className="flex flex-col">
                      <span>{gift.productName}</span>
                      <span className="text-xs text-foreground-muted">{gift.businessName}</span>
                    </span>
                  ),
                  status: (
                    <Badge mono size="sm">
                      {gift.status}
                    </Badge>
                  ),
                  charged: formatMoney(gift.price + gift.giftFee, gift.currency),
                  payout: `${formatMoney(gift.payout, gift.currency)} (−${formatMoney(gift.commission, gift.currency)})`,
                  payoutStatus: gift.payoutStatus,
                  refund: refundState(gift),
                  region: gift.region ?? '—',
                  actions: controls(gift, canRefund, canRetry),
                },
              }))}
            />
          </Panel>
        </>
      ) : (
        <ReadNotice reason={gifts.reason} />
      )}

      <Panel
        title="Voucher offers in review"
        description="Deals and gift certificates a business wants to sell. Nothing can be bought until an offer is approved, and an approved offer is sold exactly as reviewed."
      >
        {offers.ok ? (
          <DataTable
            caption="Voucher offers waiting for review, oldest first: what it is, what the buyer pays and what it is worth, when a deal’s promotional value ends, its fine print, and the decision."
            empty="No offer is waiting for review."
            columns={[
              { key: 'offer', header: 'Offer' },
              { key: 'kind', header: 'Kind' },
              { key: 'paid', header: 'Buyer pays', numeric: true },
              { key: 'face', header: 'Worth', numeric: true },
              { key: 'ends', header: 'Promotion ends' },
              { key: 'finePrint', header: 'Fine print' },
              { key: 'decision', header: 'Decision' },
            ]}
            rows={offers.data.map((offer) => ({
              key: offer.id,
              cells: {
                offer: offer.title,
                kind: offer.kind === 'deal' ? 'Deal' : 'Gift certificate',
                paid: formatMoney(offer.paidMinor, offer.currency),
                face: formatMoney(offer.faceMinor, offer.currency),
                ends: offer.promoEndsAt === null ? '—' : offer.promoEndsAt.slice(0, 10),
                finePrint: offer.finePrint.length === 0 ? '—' : offer.finePrint,
                decision: canRetry ? (
                  <VoucherOfferDecision
                    offerId={offer.id}
                    title={offer.title}
                    csrfField={<CsrfField />}
                  />
                ) : (
                  '—'
                ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={offers.reason} />
        )}
        <p className="mt-3 text-sm text-foreground-muted">
          The limits on what may be offered are the config row{' '}
          <span className="font-mono">voucher.rules</span>; the platform’s share is the{' '}
          <span className="font-mono">voucher_fee</span> fee-schedule stream. With either unset,
          vouchers are closed.
        </p>
      </Panel>

      <Panel
        title="Sold vouchers"
        description="What buyers hold: a refund somebody asked for, a transfer or a refund that has not gone out, and vouchers held because their payment is disputed. The newest 100 of each; no buyer is named."
      >
        <nav aria-label="Sold vouchers to list" className="mb-3 flex flex-wrap gap-2 text-sm">
          {ADMIN_VOUCHER_VIEWS.map((view) => (
            <Link
              key={view}
              href={`/money/gifts?vouchers=${view}` as Route}
              aria-current={view === voucherView ? 'page' : undefined}
              className="text-link underline-offset-2 hover:underline aria-[current=page]:font-semibold"
            >
              {VOUCHER_VIEW_LABELS[view]}
            </Link>
          ))}
        </nav>
        {vouchers.ok ? (
          <DataTable
            caption="Sold vouchers, newest first: what it is, its status and any hold, what was paid and what it is worth, what was redeemed and refunded, what is owed, and the refund, payout or request control when you hold its permission."
            empty={VOUCHER_VIEW_EMPTY[voucherView]}
            columns={[
              { key: 'voucher', header: 'Voucher' },
              { key: 'status', header: 'Status' },
              { key: 'paid', header: 'Paid', numeric: true },
              { key: 'face', header: 'Worth', numeric: true },
              { key: 'redeemed', header: 'Redeemed', numeric: true },
              { key: 'refunded', header: 'Refunded', numeric: true },
              { key: 'owed', header: 'Owed' },
              { key: 'actions', header: 'Actions' },
            ]}
            rows={vouchers.data.map((voucher) => ({
              key: voucher.id,
              cells: {
                voucher: (
                  <span className="flex flex-col">
                    <span>{voucher.title}</span>
                    <span className="text-xs text-foreground-muted">
                      {voucher.kind === 'deal' ? 'Deal' : 'Gift certificate'}
                    </span>
                  </span>
                ),
                status: (
                  <span
                    className="flex flex-wrap gap-1"
                    data-testid={`voucher-state-${voucher.id}`}
                  >
                    <Badge mono size="sm">
                      {voucher.status}
                    </Badge>
                    {voucher.hold === null ? null : (
                      <Badge mono size="sm">
                        {voucher.hold === 'dispute' ? 'held: dispute open' : 'held: dispute lost'}
                      </Badge>
                    )}
                  </span>
                ),
                paid: formatMoney(voucher.paidMinor, voucher.currency),
                face: formatMoney(voucher.faceMinor, voucher.currency),
                redeemed: formatMoney(voucher.redeemedMinor, voucher.currency),
                refunded: formatMoney(voucher.refundedMinor, voucher.currency),
                owed: voucherOwed(voucher),
                actions: voucherControls(voucher, canRefund, canRetry),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={vouchers.reason} />
        )}
        <p className="mt-3 text-sm text-foreground-muted">
          A refund returns only the paid value not yet redeemed and closes the voucher; promotional
          value is never money. A buyer may ask for one only while{' '}
          <span className="font-mono">voucher.rules</span> states{' '}
          <span className="font-mono">refundRequestDays</span>, and nothing is refunded until a
          request is approved here. A held voucher cannot be redeemed, refunded or paid out: a
          dispute that is won lifts the hold, and one that is lost keeps it.
        </p>
      </Panel>

      <Panel title="Rules" description="Edited in Central Settings, not here.">
        <p className="text-sm text-foreground-muted">
          Expiry, limits, the refund policy, breakage and the dispute reason are the config rows{' '}
          {GIFT_KEYS.map((key, index) => (
            <span key={key}>
              <span className="font-mono">{key}</span>
              {index < GIFT_KEYS.length - 1 ? ', ' : ''}
            </span>
          ))}
          . The gift fee and commission are the <span className="font-mono">gift_fee</span> and{' '}
          <span className="font-mono">commission_gift</span> fee-schedule streams.
        </p>
      </Panel>
    </>
  );
}

function controls(gift: AdminGift, canRefund: boolean, canRetry: boolean): React.ReactNode {
  const refundable = giftAwaitsRefund(gift);
  const retryable =
    gift.status === 'redeemed' &&
    (gift.payoutStatus === 'failed' || gift.payoutStatus === 'pending');
  if (!(canRefund && refundable) && !(canRetry && retryable)) {
    return <span className="text-foreground-subtle">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-2">
      {canRefund && refundable ? (
        <RefundGiftButton
          giftId={gift.id}
          productName={gift.productName}
          csrfField={<CsrfField />}
        />
      ) : null}
      {canRetry && retryable ? (
        <RetryPayoutButton
          giftId={gift.id}
          productName={gift.productName}
          csrfField={<CsrfField />}
        />
      ) : null}
    </span>
  );
}

/** What has not gone out for a voucher, in words: a refund, transfers, both or neither. */
function voucherOwed(voucher: AdminVoucher): string {
  const owed: string[] = [];
  if (voucher.refundOwed) owed.push('refund not issued');
  if (voucher.unpaidRedemptions > 0) {
    owed.push(
      voucher.unpaidRedemptions === 1
        ? '1 payout not sent'
        : `${voucher.unpaidRedemptions} payouts not sent`,
    );
  }
  return owed.length === 0 ? '—' : owed.join(', ');
}

/**
 * The controls a voucher's state allows, for the permissions held. A held
 * voucher draws none: the API refuses each of them while the bank decides.
 */
function voucherControls(
  voucher: AdminVoucher,
  canRefund: boolean,
  canRetry: boolean,
): React.ReactNode {
  if (voucher.hold !== null) return <span className="text-foreground-subtle">—</span>;
  const request = voucher.refundRequest;
  const refundable = voucher.refundableMinor > 0 || voucher.refundOwed;
  const retryable = voucher.unpaidRedemptions > 0;
  const draws = (canRefund && (request !== null || refundable)) || (canRetry && retryable);
  if (!draws) return <span className="text-foreground-subtle">—</span>;
  const amount = formatMoney(
    voucher.refundOwed ? voucher.refundedMinor : voucher.refundableMinor,
    voucher.currency,
  );
  return (
    <span className="flex flex-col gap-2">
      {canRefund && request !== null ? (
        <VoucherRefundRequestDecision
          requestId={request.id}
          title={voucher.title}
          amount={amount}
          csrfField={<CsrfField />}
        />
      ) : null}
      {canRefund && request === null && refundable ? (
        <RefundVoucherButton
          voucherId={voucher.id}
          title={voucher.title}
          amount={amount}
          retry={voucher.refundOwed}
          csrfField={<CsrfField />}
        />
      ) : null}
      {canRetry && retryable ? (
        <RetryVoucherPayoutsButton
          voucherId={voucher.id}
          title={voucher.title}
          csrfField={<CsrfField />}
        />
      ) : null}
    </span>
  );
}

/** Where a gift's money went back, if it did. A closed gift with no refund row is a refund still owed. */
function refundState(gift: AdminGift): string {
  if (gift.refundTransactionId !== null) return 'issued';
  if (gift.status === 'active' || !giftAwaitsRefund(gift)) return '—';
  return 'not issued — retry';
}
