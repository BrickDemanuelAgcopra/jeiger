/**
 * Advertising ▸ Placements ▸ Email (TASK-106n · `MON-3`; feature map §39
 * "Email & newsletter advertising": "email ad inventory, slot manager,
 * frequency caps, suppression for premium members, reporting"; ADR-166 §4–§5).
 * §40 gives email inventory no node, so it is a page under Placements.
 *
 * - **The rules** — the `email_ads` flag, `ads.email.frequency_cap` (no
 *   default: an unset cap fills nothing, q1124) through the config editor,
 *   premium suppression as the `ads.free` plan capability, the price as the
 *   `ad_email` row; the sends are invoiced nightly with the auction (TASK-106k, ADR-169).
 * - **Slots** — add a draft per email and position, open, close, reopen,
 *   rename.
 * - **Bookings** — the review queue (`in_review`) and every status, offset
 *   paged; approve, or reject with the note the business reads.
 * - **The report** — per slot and UTC day: considered, filled, suppressed as
 *   premium, capped, unfilled, clicks.
 *
 * Reads ask `permission.ad.read`; every write `permission.ad.manage`.
 */

import { connection } from 'next/server';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { EMAIL_AD_BOOKING_STATUSES } from '@jeiger/contracts';

import { BookingDecision, SlotControls, SlotForm } from '@/components/ad-inventory/forms';
import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { EditorLink, FlagStates, Key } from '@/components/dating/rule-panels';
import { Pager } from '@/components/pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import { AD_CONSOLES } from '@/lib/ad-consoles';
import {
  AD_INVENTORY_OUTCOMES,
  BOOKING_STATUS_TONES,
  EMAIL_ADS_PATH,
  PLACEMENTS_PATH,
  REPORT_MAX_DAYS,
  adInventoryOutcomeOf,
  bookingFilterOf,
  fillRateText,
  reportWindowOf,
  slotTotals,
} from '@/lib/ad-inventory-consoles';
import { businessPath } from '@/lib/certified-partner-consoles';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import {
  BOOKING_PAGE_SIZE,
  emailAdReport,
  listBookings,
  listSlots,
} from '@/lib/server/ad-inventory';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Email ads' };

function noManage(what: string): React.JSX.Element {
  return (
    <output className="block text-sm text-foreground-muted">
      {what} needs <Key>permission.ad.manage</Key>, which you do not hold.
    </output>
  );
}

export default async function EmailAdsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  await connection();
  const outcome = adInventoryOutcomeOf(params['done']);
  const filter = bookingFilterOf(params);
  const window = reportWindowOf(params['from'], params['to'], new Date());
  const [session, slots, bookings, report, flags, settings] = await Promise.all([
    currentSession(),
    listSlots(),
    listBookings(filter),
    emailAdReport(window),
    listFlags(),
    listConfig(),
  ]);
  const canManage = can(session, 'permission.ad.manage');
  const slotName = new Map(slots.ok ? slots.data.map((slot) => [slot.id, slot.name]) : []);
  const kept = {
    status: filter.status,
    from: window.adjusted ? undefined : (params['from'] as string | undefined),
    to: window.adjusted ? undefined : (params['to'] as string | undefined),
  };

  return (
    <>
      <PageHeader
        title="Email ads"
        description="Sponsored units at the top or bottom of the newsletter, sent to free members who opted in to marketing. A business books a slot for a span of UTC days and a number of sends, at the ad_email price fixed when it asks."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={PLACEMENTS_PATH as Route}>
          Back to Placements
        </Link>
      </p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {AD_INVENTORY_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="The rules">
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>
            <Key>email_ads</Key> off: no email carries a unit and no booking is requested.
          </li>
          <li>
            <Key>ads.email.frequency_cap</Key> — the most units one person receives in a rolling
            window, per region. It has no default: where it is unset, no email carries an ad (PRD
            §12 q1124). Edited below.
          </li>
          <li>
            A member whose plan grants <Key>ads.free</Key> is never sent a unit (counted as
            suppressed) — the plan cell is on{' '}
            <EditorLink href="/subscriptions/entitlements">Entitlements</EditorLink>.
          </li>
          <li>
            The price per thousand sends is the <Key>ad_email</Key> row for the campaign&rsquo;s
            country, on{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={REVENUE_STREAMS_PATH as Route}
            >
              Revenue Streams
            </Link>
            ; with no row a booking is refused (<Key>not_priced</Key>). Each night every send group
            of a completed UTC day is invoiced to the advertiser at its booking&rsquo;s price, with
            the auction; a decline makes the advertiser past due and its bookings stop filling.
          </li>
        </ul>
      </Panel>
      <FlagStates flags={['email_ads']} result={flags} />
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={AD_CONSOLES.email.keys}
        emptyMessage="The frequency cap is not in the catalogue this API serves."
      />

      <Panel
        title="Slots"
        description="One per email and position. A closed slot is filled in no email and takes no booking; bookings keep their terms. GET /admin/ads/email/slots."
      >
        {slots.ok ? (
          <DataTable
            caption="Email ad slots"
            columns={[
              { key: 'name', header: 'Slot' },
              { key: 'where', header: 'Email · position', mono: true },
              { key: 'status', header: 'Status' },
              ...(canManage ? [{ key: 'act' as const, header: 'Change' }] : []),
            ]}
            rows={slots.data.map((slot) => ({
              key: slot.id,
              cells: {
                name: slot.name,
                where: `${slot.templateKey} · ${slot.position}`,
                status: (
                  <Badge
                    size="sm"
                    mono
                    tone={
                      slot.status === 'open'
                        ? 'success'
                        : slot.status === 'draft'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {slot.status}
                  </Badge>
                ),
                act: <SlotControls slot={slot} csrfField={<CsrfField />} />,
              },
            }))}
            empty="No slot exists, so no email carries an ad."
          />
        ) : (
          <ReadNotice reason={slots.reason} />
        )}
        <div className="mt-4">
          {canManage ? (
            <SlotForm csrfField={<CsrfField />} />
          ) : (
            noManage('Adding or changing a slot')
          )}
        </div>
      </Panel>

      <Panel
        title="Bookings"
        description="Every booking waits for an administrator (q1131). Newest first. GET /admin/ads/email/bookings."
      >
        <form
          method="get"
          action={EMAIL_ADS_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Filter bookings"
        >
          <FilterSelect
            id="filter-status"
            name="status"
            label="Status"
            value={filter.status}
            any="every status"
            options={EMAIL_AD_BOOKING_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          {kept.from === undefined ? null : <input type="hidden" name="from" value={kept.from} />}
          {kept.to === undefined ? null : <input type="hidden" name="to" value={kept.to} />}
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {bookings.ok ? (
          <>
            <DataTable
              caption="Email bookings, newest first"
              columns={[
                { key: 'slot', header: 'Slot' },
                { key: 'who', header: 'Business · campaign', mono: true },
                { key: 'days', header: 'UTC days', mono: true },
                { key: 'sends', header: 'Sends', numeric: true },
                { key: 'price', header: 'Per 1 000', numeric: true },
                { key: 'charge', header: 'So far / at most', numeric: true },
                { key: 'status', header: 'Status' },
                ...(canManage ? [{ key: 'act' as const, header: 'Decide' }] : []),
              ]}
              rows={bookings.data.items.map((booking) => ({
                key: booking.id,
                cells: {
                  slot: slotName.get(booking.slotId) ?? (
                    <span className="font-mono">{booking.slotId.slice(0, 8)}</span>
                  ),
                  who: (
                    <>
                      <Link
                        className="text-link underline underline-offset-2"
                        href={businessPath(booking.businessId) as Route}
                      >
                        {booking.businessId.slice(0, 8)}
                      </Link>
                      {' · '}
                      <Link
                        className="text-link underline underline-offset-2"
                        href={
                          `/advertising/campaigns/${encodeURIComponent(booking.campaignId)}` as Route
                        }
                      >
                        {booking.campaignId.slice(0, 8)}
                      </Link>
                    </>
                  ),
                  days: `${booking.startsOn} → ${booking.endsOn}`,
                  sends: `${booking.sends} / ${booking.maxSends}`,
                  price: formatMoney(booking.pricePerThousandMinor, booking.currency),
                  charge: `${formatMoney(booking.chargeSoFarMinor, booking.currency)} / ${formatMoney(booking.maxChargeMinor, booking.currency)}`,
                  status: (
                    <>
                      <Badge size="sm" mono tone={BOOKING_STATUS_TONES[booking.status]}>
                        {booking.status}
                      </Badge>
                      {booking.decisionNote === null ? null : (
                        <span className="block text-xs text-foreground-muted">
                          {booking.decisionNote}
                        </span>
                      )}
                    </>
                  ),
                  act: <BookingDecision booking={booking} csrfField={<CsrfField />} />,
                },
              }))}
              empty={
                filter.status === 'in_review' ? 'Nothing waits for review.' : 'No booking matches.'
              }
            />
            <Pager
              path={EMAIL_ADS_PATH}
              params={kept}
              offset={filter.offset}
              shown={bookings.data.items.length}
              total={bookings.data.total}
              pageSize={BOOKING_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={bookings.reason} />
        )}
      </Panel>

      <Panel
        title="Report"
        description={`Per slot and UTC day, at most ${REPORT_MAX_DAYS} days. GET /admin/ads/email/report.`}
      >
        <form
          method="get"
          action={EMAIL_ADS_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Report window"
        >
          {(['from', 'to'] as const).map((name) => (
            <div key={name} className="grid gap-1.5">
              <label htmlFor={`report-${name}`} className="type-caption text-foreground-muted">
                {name === 'from' ? 'From (UTC day)' : 'To (UTC day)'}
              </label>
              <input
                id={`report-${name}`}
                name={name}
                type="date"
                defaultValue={window[name]}
                className="h-9 rounded-card border border-border bg-surface px-2 font-mono text-sm"
              />
            </div>
          ))}
          {filter.status === undefined ? null : (
            <input type="hidden" name="status" value={filter.status} />
          )}
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {window.adjusted ? (
          <output className="mb-3 block text-sm text-warning">
            That window could not be read, so the last 30 days are shown.
          </output>
        ) : null}
        {report.ok && slots.ok ? (
          <DataTable
            caption="Email ad delivery per slot"
            columns={[
              { key: 'slot', header: 'Slot' },
              { key: 'considered', header: 'Considered', numeric: true },
              { key: 'filled', header: 'Filled', numeric: true },
              { key: 'rate', header: 'Fill rate', numeric: true },
              { key: 'premium', header: 'Suppressed (premium)', numeric: true },
              { key: 'capped', header: 'Capped', numeric: true },
              { key: 'unfilled', header: 'Unfilled', numeric: true },
              { key: 'clicks', header: 'Clicks', numeric: true },
            ]}
            rows={slots.data.map((slot) => {
              const totals = slotTotals(report.data.days, slot.id);
              return {
                key: slot.id,
                cells: {
                  slot: slot.name,
                  considered: totals.considered,
                  filled: totals.filled,
                  rate: fillRateText(totals),
                  premium: totals.suppressedPremium,
                  capped: totals.capped,
                  unfilled: totals.unfilled,
                  clicks: totals.clicks,
                },
              };
            })}
            empty="No slot to report."
          />
        ) : (
          <ReadNotice
            reason={report.ok ? (slots.ok ? 'unavailable' : slots.reason) : report.reason}
          />
        )}
      </Panel>
    </>
  );
}
