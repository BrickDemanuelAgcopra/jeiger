/**
 * A brand campaign's daily budget per location (TASK-335 · `ADS-5`).
 *
 * One money box per active location. The contract line's cap is shared by
 * every location; a box here is a smaller limit for one of them. A location
 * that reaches it stops being drawn for the day and the others carry on.
 */

import { getTranslations } from 'next-intl/server';
import type { CampaignLocationBudget } from '@jeiger/contracts';
import { Input } from '@jeiger/ui';

import { saveLocationBudgetsAction } from '@/actions/organization-ads.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { LOCATION_BUDGET_FIELD, boxFromMinor } from '@/lib/organization-location-budgets';
import type { ReadResult } from '@/lib/server/read';

export async function LocationBudgets({
  organizationId,
  campaignId,
  currency,
  budgets,
  locations,
  writable,
  csrfField,
}: {
  readonly organizationId: string;
  readonly campaignId: string;
  readonly currency: string;
  readonly budgets: ReadResult<readonly CampaignLocationBudget[]>;
  readonly locations: readonly { readonly id: string; readonly label: string }[];
  /** False when the plan or the organization's state refuses the write; the budgets still show. */
  readonly writable: boolean;
  readonly csrfField: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('organizations.ads.locationBudgets');
  const stated = new Map(
    (budgets.ok ? budgets.data : []).map((row) => [row.businessId, row.dailyBudgetMinor]),
  );

  return (
    <Panel title={t('title')} description={t('hint', { currency })}>
      {!budgets.ok ? (
        <ReadNotice reason={budgets.reason} />
      ) : locations.length === 0 ? (
        <EmptyNotice>{t('none')}</EmptyNotice>
      ) : (
        <ActionForm
          action={saveLocationBudgetsAction}
          csrfField={csrfField}
          hidden={{ organizationId, campaignId, currency }}
          success={t('saved')}
          label={t('title')}
        >
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="location-budgets">
            {locations.map((location) => (
              <li key={location.id}>
                <Input
                  name={`${LOCATION_BUDGET_FIELD}${location.id}`}
                  label={location.label}
                  inputMode="decimal"
                  placeholder={t('noBudget')}
                  defaultValue={boxFromMinor(stated.get(location.id), currency)}
                  disabled={!writable}
                />
              </li>
            ))}
          </ul>
          {writable ? <Submit>{t('save')}</Submit> : null}
        </ActionForm>
      )}
    </Panel>
  );
}
