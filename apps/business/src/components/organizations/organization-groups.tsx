'use client';

/**
 * Location groups (P101e): a name and the active locations in it. Saving the
 * members **replaces** them (`PUT …/members`), so every active location is a
 * box, ticked when it is in the group now.
 */

import { useTranslations } from 'next-intl';
import { Checkbox, Input } from '@jeiger/ui';
import {
  LOCATION_GROUP_NAME_MAX,
  type OrganizationLocation,
  type OrganizationLocationGroup,
} from '@jeiger/contracts';

import {
  createLocationGroupAction,
  deleteLocationGroupAction,
  renameLocationGroupAction,
  setLocationGroupMembersAction,
} from '@/actions/organization.actions';
import { ActionForm, Submit } from '@/components/action-form';

export function CreateLocationGroupForm({
  organizationId,
  csrfField,
}: {
  readonly organizationId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.groups');
  return (
    <ActionForm
      action={createLocationGroupAction}
      csrfField={csrfField}
      hidden={{ organizationId }}
      label={t('createTitle')}
      className="flex max-w-xl flex-wrap items-end gap-2"
    >
      <Input
        name="name"
        label={t('name')}
        required
        maxLength={LOCATION_GROUP_NAME_MAX}
        containerClassName="min-w-60 flex-1"
      />
      <Submit>{t('create')}</Submit>
    </ActionForm>
  );
}

export function LocationGroupCard({
  organizationId,
  group,
  locations,
  mayChange,
  csrfField,
}: {
  readonly organizationId: string;
  readonly group: OrganizationLocationGroup;
  /** The organization's active locations — the boxes. */
  readonly locations: readonly OrganizationLocation[];
  readonly mayChange: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.groups');
  const members = new Set(group.businessIds);

  return (
    <article
      className="space-y-4 rounded-lg border border-border p-4"
      aria-labelledby={`group-${group.id}`}
      data-testid="location-group"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`group-${group.id}`} className="type-title">
          {group.name}
        </h3>
        <span className="text-sm text-foreground-muted">
          {t('count', { count: group.businessIds.length })}
        </span>
      </div>

      {mayChange ? (
        <>
          <ActionForm
            action={renameLocationGroupAction}
            csrfField={csrfField}
            hidden={{ organizationId, groupId: group.id }}
            label={`${t('rename')} — ${group.name}`}
            className="flex flex-wrap items-end gap-2"
          >
            <Input
              name="name"
              label={t('name')}
              required
              maxLength={LOCATION_GROUP_NAME_MAX}
              defaultValue={group.name}
              containerClassName="min-w-60 flex-1"
            />
            <Submit size="sm" variant="secondary">
              {t('rename')}
            </Submit>
          </ActionForm>

          {locations.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noLocations')}</p>
          ) : (
            <ActionForm
              action={setLocationGroupMembersAction}
              csrfField={csrfField}
              hidden={{ organizationId, groupId: group.id }}
              label={t('members', { name: group.name })}
            >
              <fieldset className="space-y-2">
                <legend className="type-label">{t('members', { name: group.name })}</legend>
                <p className="text-sm text-foreground-muted">{t('membersHint')}</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {locations.map((location) => (
                    <Checkbox
                      key={location.businessId}
                      name="businessIds"
                      value={location.businessId}
                      defaultChecked={members.has(location.businessId)}
                      label={location.businessName ?? location.businessId}
                    />
                  ))}
                </div>
              </fieldset>
              <Submit size="sm">{t('saveMembers')}</Submit>
            </ActionForm>
          )}

          <ActionForm
            action={deleteLocationGroupAction}
            csrfField={csrfField}
            hidden={{ organizationId, groupId: group.id }}
            className="inline"
          >
            <Submit size="sm" variant="ghost">
              {`${t('delete')} — ${group.name}`}
            </Submit>
          </ActionForm>
        </>
      ) : (
        <ul className="list-inside list-disc text-sm">
          {locations
            .filter((location) => members.has(location.businessId))
            .map((location) => (
              <li key={location.businessId}>{location.businessName ?? location.businessId}</li>
            ))}
        </ul>
      )}
    </article>
  );
}
