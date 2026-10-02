/**
 * A campaign's offline attribution on its own page (P101k · `ADS-3` over
 * P101d): its tracking numbers — each bought for one of its locations, shown
 * on units drawn there, ringing that listing's own phone and counting calls
 * against this campaign — and its offline figures (conversions reported,
 * Store Visits, tracked calls) by the campaign's own day.
 *
 * Buying a number is `@Requires('enterprise.ads')` and asks
 * `ads_offline_attribution` in the service, so the form is drawn by that step;
 * releasing is never gated. Counts only: nothing here names a caller or a
 * converter, because nothing stored does.
 */

import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import type { AdAttributionReport, AdTrackingNumber } from '@jeiger/contracts';

import {
  provisionTrackingNumberAction,
  releaseTrackingNumberAction,
} from '@/actions/organization-ads.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { OrganizationAdsStep } from '@/components/organizations/organization-ads-header';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { formatInstant } from '@/lib/developer-view';
import type { CapabilityStep } from '@/lib/organization-capability';
import type { ReadResult } from '@/lib/server/read';

export async function CampaignAttribution({
  organizationId,
  campaignId,
  numbers,
  figures,
  locations,
  step,
  csrfField,
}: {
  readonly organizationId: string;
  readonly campaignId: string;
  readonly numbers: ReadResult<readonly AdTrackingNumber[]>;
  readonly figures: ReadResult<AdAttributionReport>;
  /** The organization's active locations, labelled. */
  readonly locations: readonly { readonly id: string; readonly label: string }[];
  readonly step: CapabilityStep;
  readonly csrfField: React.ReactNode;
}): Promise<React.JSX.Element> {
  const [t, locale] = await Promise.all([
    getTranslations('organizations.ads.attribution'),
    getLocale(),
  ]);
  const label = new Map(locations.map((location) => [location.id, location.label]));

  return (
    <>
      <Panel title={t('numbersTitle')} description={t('numbersHint')}>
        <div className="flex flex-col gap-4">
          {!numbers.ok ? (
            <ReadNotice reason={numbers.reason} />
          ) : numbers.data.length === 0 ? (
            <EmptyNotice>{t('noNumbers')}</EmptyNotice>
          ) : (
            <DataTable
              caption={t('numbersTitle')}
              empty={t('noNumbers')}
              columns={[
                { key: 'number', header: t('number'), mono: true },
                { key: 'location', header: t('rings') },
                { key: 'since', header: t('created') },
                { key: 'state', header: t('state') },
              ]}
              rows={numbers.data.map((number) => ({
                key: number.id,
                cells: {
                  number: number.number,
                  location: label.get(number.businessId) ?? t('aLocation'),
                  since: formatInstant(number.createdAt, locale),
                  state:
                    number.releasedAt === null ? (
                      <ActionForm
                        action={releaseTrackingNumberAction}
                        csrfField={csrfField}
                        hidden={{ organizationId, campaignId, numberId: number.id }}
                        className="inline"
                      >
                        <Submit
                          size="sm"
                          variant="ghost"
                          data-testid={`tracking-release-${number.id}`}
                        >
                          {t('release', { number: number.number })}
                        </Submit>
                      </ActionForm>
                    ) : (
                      <Badge size="sm">{t('released')}</Badge>
                    ),
                },
              }))}
            />
          )}
          {step !== 'open' ? (
            <OrganizationAdsStep step={step} />
          ) : locations.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noLocations')}</p>
          ) : (
            <ActionForm
              action={provisionTrackingNumberAction}
              csrfField={csrfField}
              hidden={{ organizationId, campaignId }}
              className="flex flex-wrap items-end gap-2"
              label={t('buyLabel')}
            >
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`tracking-location-${campaignId}`} className="text-sm">
                  {t('location')}
                </label>
                <select
                  id={`tracking-location-${campaignId}`}
                  name="businessId"
                  defaultValue=""
                  className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
                >
                  <option value="">{t('choose')}</option>
                  {locations.map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.label}
                    </option>
                  ))}
                </select>
              </div>
              <Submit size="sm" variant="secondary" data-testid="tracking-buy">
                {t('buy')}
              </Submit>
            </ActionForm>
          )}
        </div>
      </Panel>

      <Panel title={t('figuresTitle')} description={t('figuresHint')}>
        {!figures.ok ? (
          <ReadNotice reason={figures.reason} />
        ) : (
          <div className="flex flex-col gap-3">
            <dl className="grid gap-3 text-sm sm:grid-cols-4" data-testid="offline-totals">
              <div>
                <dt className="text-foreground-muted">{t('apiConversions')}</dt>
                <dd className="tabular-nums">{figures.data.totals.apiConversions}</dd>
              </div>
              <div>
                <dt className="text-foreground-muted">{t('storeVisits')}</dt>
                <dd className="tabular-nums">{figures.data.totals.storeVisits}</dd>
              </div>
              <div>
                <dt className="text-foreground-muted">{t('counterRedemptions')}</dt>
                <dd className="tabular-nums">{figures.data.totals.counterRedemptions}</dd>
              </div>
              <div>
                <dt className="text-foreground-muted">{t('calls')}</dt>
                <dd className="tabular-nums">{figures.data.totals.calls}</dd>
              </div>
            </dl>
            <DataTable
              caption={t('figuresTitle')}
              empty={t('noFigures')}
              columns={[
                { key: 'day', header: t('day') },
                { key: 'api', header: t('apiConversions'), numeric: true },
                { key: 'visits', header: t('storeVisits'), numeric: true },
                { key: 'counter', header: t('counterRedemptions'), numeric: true },
                { key: 'calls', header: t('calls'), numeric: true },
              ]}
              rows={figures.data.days.map((day) => ({
                key: day.day,
                cells: {
                  day: day.day,
                  api: String(day.apiConversions),
                  visits: String(day.storeVisits),
                  counter: String(day.counterRedemptions),
                  calls: String(day.calls),
                },
              }))}
            />
          </div>
        )}
      </Panel>
    </>
  );
}
