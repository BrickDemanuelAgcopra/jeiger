/**
 * The venue block (`BIZ-4`, feature map §7's venue row).
 *
 * ## There is no `<Gate>` here, and that is the interesting decision
 *
 * `PUT /businesses/:id/venue` carries `@Requires('venue.book')`, so it is
 * tempting to resolve the same key client-side and hide the form. It would be
 * wrong: **`GET /me/can` cannot answer this key**. PDD §6 step 3 asks the
 * category registry whether a business of this kind may be a venue, and
 * `CategoryEligibilityHook` needs `categoryIds` — which a bare `/me/can` has
 * no way to supply. `BusinessCategoryContextGuard` puts them on the request
 * for the *write* route and nowhere else.
 *
 * So a gate here would resolve a `mode` denial for every listing the moment any
 * category eligibility rule exists, and hide the form from businesses that are
 * perfectly entitled to it. (The first draft did exactly that, and the browser
 * spec found it: the switch was never rendered.)
 *
 * The form is therefore always drawn, and the three refusals arrive where they
 * can be told apart:
 *
 * - **`permission.business.edit`** — checked here, because a membership *is*
 *   per listing and this page has it.
 * - **`reason: 'mode'`** — an ineligible category, from the action, naming the
 *   category rule rather than a plan.
 * - **`reason: 'plan'`** — from the action too, with the API's own
 *   `upgradePath` in the envelope.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { venueBookingModelOf } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { VenueForm, VenueTypesForm } from '@/components/venue/venue-form';
import { VenueLayoutForm } from '@/components/venue/venue-layout-form';
import { VenueModeForm } from '@/components/venue/venue-mode-form';
import { VenuePaymentProfileForm } from '@/components/venue/venue-payment-profile-form';
import {
  VenueBlocksPanel,
  VenuePromosPanel,
  VenueUnitDetailsForm,
} from '@/components/venue/venue-desk';
import { can } from '@/lib/membership';
import { TeeSheetForm } from '@/components/venue/tee-sheet-form';
import { VenueExtrasForm } from '@/components/venue/venue-extras-form';
import { VenuePricingForm } from '@/components/venue/venue-pricing-form';
import {
  businessDetail,
  teeSheet,
  venueExtras,
  venuePricing,
  venueLayout,
  venueMode,
  venueOffers,
  venuePaymentProfile,
  venueBlocks,
  venuePromos,
} from '@/lib/server/business';
import { myFlagsOf } from '@/lib/server/flags';
import { membership } from '@/lib/server/memberships';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('venue');
  return { title: t('title') };
}

export default async function VenuePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const layoutSaved = query['done'] === 'layout';
  const teeBlockSaved = query['done'] === 'teeBlock';
  const extrasSaved = query['done'] === 'extras';
  const pricingSaved = query['done'] === 'pricing';
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('venue')]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const [detail, flags] = await Promise.all([
    businessDetail(businessId),
    myFlagsOf([
      'venue_types',
      'venue_units',
      'venue_shared_space',
      'venue_instant_book',
      'venue_facility_payment',
      'venue_location_only',
      'venue_tee_sheets',
      'venue_extras',
      'venue_external_booking',
      'venue_dynamic_pricing',
      'venue_manual_payment',
      'venue_availability_calendar',
      'venue_promo_codes',
    ]),
  ]);
  /*
   * Venue types (TASK-240) are read only when they can be drawn: the flag is
   * on (`GET /flags/evaluate`, because no route carries `@Requires()` for it)
   * and the listing is already a venue — the write refuses one that is not.
   */
  const capable = detail.ok && detail.data.venueCapable;
  const offers = flags.venue_types && capable ? await venueOffers(businessId) : undefined;
  // TASK-241a/b: the courts the offers became, and (shared spaces on) their layout.
  const layout = flags.venue_units && capable ? await venueLayout(businessId) : undefined;
  // TASK-282 (`EVT-26`): how organizers pay by QR, where bookings are paid that way.
  const paymentProfile =
    flags.venue_manual_payment && capable ? await venuePaymentProfile(businessId) : undefined;
  // TASK-241f: bookable venue or location-only place.
  const mode = flags.venue_location_only && capable ? await venueMode(businessId) : undefined;
  const offeredTypes =
    offers?.ok === true
      ? offers.data.available.filter((type) =>
          offers.data.items.some((item) => item.venueTypeId === type.id),
        )
      : [];
  // TASK-243c: each offered type sold by player place (a golf course) has a tee sheet.
  const golfTypes = flags.venue_tee_sheets
    ? offeredTypes.filter((type) => venueBookingModelOf(type) === 'places')
    : [];
  const teeSheets = await Promise.all(
    golfTypes.map(async (type) => ({ type, read: await teeSheet(businessId, type.id) })),
  );
  // TASK-243d: every offered type may sell priced extras (carts, shoes, rental clubs).
  const extrasReads = flags.venue_extras
    ? await Promise.all(
        offeredTypes.map(async (type) => ({ type, read: await venueExtras(businessId, type.id) })),
      )
    : [];
  // TASK-243p: an hourly offer (courts, lanes, rooms) may price by day, time and demand.
  const pricingReads = flags.venue_dynamic_pricing
    ? await Promise.all(
        offeredTypes
          .filter((type) => venueBookingModelOf(type) === 'exclusive')
          .map(async (type) => ({ type, read: await venuePricing(businessId, type.id) })),
      )
    : [];
  // TASK-284/287/289 (q1498): the venue's own hours, its codes and its desk screen.
  const hourly = offeredTypes.filter((type) => venueBookingModelOf(type) === 'exclusive');
  const blocks =
    flags.venue_availability_calendar && layout?.ok === true && hourly.length > 0
      ? await venueBlocks(businessId)
      : undefined;
  const promos = flags.venue_promo_codes && capable ? await venuePromos(businessId) : undefined;
  const slug = detail.ok ? detail.data.slug : null;
  const currency =
    detail.ok &&
    typeof (detail.data.venuePricing as { currency?: unknown } | null)?.currency === 'string'
      ? (detail.data.venuePricing as { currency: string }).currency
      : null;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      {/*
       * A venue with no time zone reads "Availability not stated" to every
       * organizer, and only the Hours page sets one (prod walk, 2026-11-23).
       */}
      {detail.ok && detail.data.venueCapable && detail.data.timezone === null ? (
        <output className="mb-4 block text-sm" data-testid="venue-no-timezone">
          {t('noTimezone')}{' '}
          <Link
            href={`/b/${businessId}/hours` as Route}
            className="font-semibold underline underline-offset-4"
          >
            {t('noTimezoneLink')}
          </Link>
        </output>
      ) : null}
      <Panel title={t('capable')}>
        {detail.ok ? (
          <VenueForm
            businessId={businessId}
            venueCapable={detail.data.venueCapable}
            venueCapacity={detail.data.venueCapacity}
            pricing={detail.data.venuePricing as Record<string, unknown> | null}
            availability={detail.data.venueAvailability as Record<string, unknown> | null}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={detail.reason} />
        )}
      </Panel>
      {flags.venue_types && detail.ok ? (
        <Panel title={t('types.title')} description={t('types.explainer')}>
          {!capable ? (
            <EmptyNotice>{t('types.notCapable')}</EmptyNotice>
          ) : offers === undefined ? null : !offers.ok ? (
            <ReadNotice reason={offers.reason} />
          ) : offers.data.available.length === 0 && offers.data.items.length === 0 ? (
            <EmptyNotice>{t('types.none')}</EmptyNotice>
          ) : (
            <VenueTypesForm
              /*
               * Remounted when a count changes: a layout save sets each type's
               * count from its units, and an uncontrolled box kept the old one
               * — saving it then retired the extra courts (prod walk,
               * 2026-11-22: 4 shown, 6 laid out).
               */
              key={offers.data.items.map((item) => `${item.venueTypeId}:${item.units}`).join(',')}
              businessId={businessId}
              offers={offers.data}
              csrfField={<CsrfField />}
              instantOpen={flags.venue_instant_book}
              paymentsOpen={flags.venue_facility_payment}
              externalOpen={flags.venue_external_booking}
              currency={
                typeof (detail.data.venuePricing as { currency?: unknown } | null)?.currency ===
                'string'
                  ? (detail.data.venuePricing as { currency: string }).currency
                  : null
              }
            />
          )}
        </Panel>
      ) : null}
      {paymentProfile === undefined ? null : (
        <Panel title={t('payment.title')} description={t('payment.explainer')}>
          {paymentProfile.ok ? (
            <VenuePaymentProfileForm
              businessId={businessId}
              profile={paymentProfile.data}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={paymentProfile.reason} />
          )}
        </Panel>
      )}
      {mode === undefined ? null : (
        <Panel title={t('mode.title')} description={t('mode.explainer')}>
          {mode.ok ? (
            <VenueModeForm
              businessId={businessId}
              mode={mode.data.mode}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={mode.reason} />
          )}
        </Panel>
      )}
      {teeSheets.map(({ type, read }) => (
        <Panel
          key={type.id}
          title={t('teeSheet.title', { name: type.name })}
          description={t('teeSheet.explainer')}
        >
          {teeBlockSaved ? (
            <output className="mb-3 block text-sm" data-testid="tee-block-saved">
              {t('teeSheet.blockSaved')}
            </output>
          ) : null}
          {read.ok ? (
            <TeeSheetForm
              businessId={businessId}
              view={read.data}
              currency={currency}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={read.reason} />
          )}
        </Panel>
      ))}
      {extrasReads.map(({ type, read }) => (
        <Panel
          key={`extras-${type.id}`}
          title={t('extras.title', { name: type.name })}
          description={t('extras.explainer')}
        >
          {extrasSaved ? (
            <output className="mb-3 block text-sm" data-testid="venue-extras-saved">
              {t('extras.saved')}
            </output>
          ) : null}
          {read.ok ? (
            <VenueExtrasForm
              key={read.data.extras.map((extra) => extra.id).join(',')}
              businessId={businessId}
              view={read.data}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={read.reason} />
          )}
        </Panel>
      ))}
      {pricingReads.map(({ type, read }) => (
        <Panel
          key={`pricing-${type.id}`}
          title={t('dynamicPricing.title', { name: type.name })}
          description={t('dynamicPricing.explainer')}
        >
          {pricingSaved ? (
            <output className="mb-3 block text-sm" data-testid="venue-pricing-saved">
              {t('dynamicPricing.saved')}
            </output>
          ) : null}
          {read.ok ? (
            <VenuePricingForm
              key={JSON.stringify([read.data.rates, read.data.demand])}
              businessId={businessId}
              view={read.data}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={read.reason} />
          )}
        </Panel>
      ))}
      {layout?.ok === true && layout.data.units.some((unit) => unit.status === 'active') ? (
        <Panel title={t('desk.units.title')} description={t('desk.units.explainer')}>
          <div className="flex flex-col gap-3">
            {layout.data.units
              .filter((unit) => unit.status === 'active')
              .map((unit) => (
                <VenueUnitDetailsForm
                  key={`${unit.id}:${JSON.stringify(unit.details ?? null)}`}
                  businessId={businessId}
                  unit={unit}
                  csrfField={<CsrfField />}
                />
              ))}
          </div>
        </Panel>
      ) : null}
      {blocks === undefined || layout?.ok !== true ? null : (
        <Panel title={t('desk.blocks.title')} description={t('desk.blocks.explainer')}>
          {query['done'] === 'block' || query['done'] === 'unblock' ? (
            <output className="mb-3 block text-sm" data-testid="venue-block-saved">
              {t(query['done'] === 'block' ? 'desk.blocks.saved' : 'desk.blocks.removed')}
            </output>
          ) : null}
          {blocks.ok ? (
            <VenueBlocksPanel
              key={blocks.data.blocks.map((block) => block.id).join(',')}
              businessId={businessId}
              blocks={blocks.data.blocks}
              types={hourly.map((type) => ({ id: type.id, name: type.name }))}
              units={layout.data.units}
              timezone={detail.ok ? (detail.data.timezone ?? 'UTC') : 'UTC'}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={blocks.reason} />
          )}
        </Panel>
      )}
      {promos === undefined ? null : (
        <Panel title={t('desk.promos.title')} description={t('desk.promos.explainer')}>
          {query['done'] === 'promo' || query['done'] === 'promoStatus' ? (
            <output className="mb-3 block text-sm" data-testid="venue-promo-saved">
              {t('desk.promos.saved')}
            </output>
          ) : null}
          {promos.ok ? (
            <VenuePromosPanel
              key={promos.data.promos
                .map((promo) => `${promo.id}:${String(promo.active)}`)
                .join(',')}
              businessId={businessId}
              promos={promos.data.promos}
              currency={promos.data.currency}
              types={offeredTypes.map((type) => ({ id: type.id, name: type.name }))}
              open={flags.venue_promo_codes}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={promos.reason} />
          )}
        </Panel>
      )}
      {flags.venue_availability_calendar && slug !== null && hourly.length > 0 ? (
        <Panel title={t('desk.board.title')} description={t('desk.board.explainer')}>
          <ul className="flex flex-col gap-1 text-sm" data-testid="venue-desk-board">
            {hourly.map((type) => (
              <li key={type.id}>
                {type.name}: <code>{`/biz/${slug}/board?type=${type.key}`}</code>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      {layout === undefined ? null : (
        <Panel title={t('units.title')} description={t('units.explainer')}>
          {layoutSaved ? (
            <output className="mb-3 block text-sm" data-testid="layout-saved">
              {t('units.saved')}
            </output>
          ) : null}
          {layout.ok ? (
            <VenueLayoutForm
              key={layout.data.units.map((unit) => `${unit.id}:${unit.status}`).join(',')}
              businessId={businessId}
              layout={layout.data}
              types={offeredTypes.map((type) => ({ id: type.id, name: type.name }))}
              editable={flags.venue_shared_space && offeredTypes.length > 0}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={layout.reason} />
          )}
        </Panel>
      )}
    </>
  );
}
