'use client';

/**
 * The organization's locations (P101e). Adding one is offered only for a
 * listing whose team the viewer manages — the API asks
 * `permission.team.manage` at **both** the organization and the listing
 * (q956), so a listing they cannot vouch for is never on the list. Each
 * control is drawn only where its permission is held; without it a sentence
 * names the key.
 */

import { useFormatter, useTranslations } from 'next-intl';
import { Badge, Input, Select } from '@jeiger/ui';
import type { OrganizationLocation, OrganizationLocationGroup } from '@jeiger/contracts';

import {
  addLocationAction,
  removeLocationAction,
  setStoreCodeAction,
} from '@/actions/organization.actions';
import { ActionForm, Submit } from '@/components/action-form';

export function LocationTable({
  organizationId,
  locations,
  groups,
  mayEdit,
  mayManageTeam,
  csrfField,
}: {
  readonly organizationId: string;
  readonly locations: readonly OrganizationLocation[];
  readonly groups: readonly OrganizationLocationGroup[];
  /** `permission.business.edit` here, and the organization active. */
  readonly mayEdit: boolean;
  /** `permission.team.manage` here, and the organization active. */
  readonly mayManageTeam: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.locations');
  const format = useFormatter();
  const groupName = new Map(groups.map((group) => [group.id, group.name]));

  if (locations.length === 0) return <p className="text-sm text-foreground-muted">{t('empty')}</p>;

  return (
    <ul className="divide-y divide-border" data-testid="organization-locations">
      {locations.map((location) => {
        const name = location.businessName ?? t('gone');
        return (
          <li
            key={location.id}
            className="flex flex-wrap items-start justify-between gap-3 py-3"
            data-testid="organization-location"
          >
            <div className="min-w-0 space-y-1 text-sm">
              <p className="font-medium">{name}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                {location.storeCode === null ? null : (
                  <Badge mono size="sm" tone="neutral">
                    {location.storeCode}
                  </Badge>
                )}
                {location.locationGroupIds.map((groupId) => (
                  <Badge key={groupId} size="sm" tone="uv">
                    {groupName.get(groupId) ?? groupId}
                  </Badge>
                ))}
              </div>
              <p className="text-xs text-foreground-muted">
                {t('joined', { date: format.dateTime(new Date(location.joinedAt), 'short') })}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              {mayEdit ? (
                <ActionForm
                  action={setStoreCodeAction}
                  csrfField={csrfField}
                  hidden={{ organizationId, locationId: location.id }}
                  success={t('codeSaved')}
                  className="flex flex-wrap items-end gap-2"
                  label={`${t('storeCode')} — ${name}`}
                >
                  <Input
                    name="storeCode"
                    label={t('storeCode')}
                    mono
                    maxLength={64}
                    defaultValue={location.storeCode ?? ''}
                    containerClassName="w-40"
                  />
                  <Submit size="sm" variant="secondary">
                    {t('saveCode')}
                  </Submit>
                </ActionForm>
              ) : null}
              {mayManageTeam ? (
                <ActionForm
                  action={removeLocationAction}
                  csrfField={csrfField}
                  hidden={{ organizationId, locationId: location.id }}
                  className="inline"
                >
                  <Submit size="sm" variant="ghost">
                    {t('remove', { name })}
                  </Submit>
                </ActionForm>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function FormerLocations({
  locations,
}: {
  readonly locations: readonly OrganizationLocation[];
}): React.JSX.Element {
  const t = useTranslations('organizations.locations');
  const format = useFormatter();
  return (
    <ul className="divide-y divide-border text-sm">
      {locations.map((location) => (
        <li key={location.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
          <span>{location.businessName ?? t('gone')}</span>
          <span className="text-xs text-foreground-muted">
            {t(`status.${location.status}`)}
            {location.endedAt === null
              ? ''
              : ` · ${t('ended', { date: format.dateTime(new Date(location.endedAt), 'short') })}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function AddLocationForm({
  organizationId,
  candidates,
  csrfField,
}: {
  readonly organizationId: string;
  /** Listings whose team the viewer manages that are not already active locations here. */
  readonly candidates: readonly { readonly id: string; readonly name: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.locations');
  if (candidates.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('noneToAdd')}</p>;
  }
  return (
    <ActionForm
      action={addLocationAction}
      csrfField={csrfField}
      hidden={{ organizationId }}
      success={t('added')}
      label={t('addTitle')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('addHint')}</p>
      <Select
        name="businessId"
        label={t('listing')}
        options={candidates.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
      />
      <Input
        name="storeCode"
        label={t('storeCode')}
        mono
        maxLength={64}
        hint={t('storeCodeHint')}
      />
      <Submit>{t('add')}</Submit>
    </ActionForm>
  );
}
