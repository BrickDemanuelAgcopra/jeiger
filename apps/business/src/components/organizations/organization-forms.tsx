'use client';

/**
 * Founding, the profile and closing (P101e). Founding asks nothing first: the
 * write is `@Requires('enterprise.organizations')`, and its refusal is worded
 * by the `can()` step it stopped at.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Checkbox, Input } from '@jeiger/ui';
import {
  ORGANIZATION_DESCRIPTION_MAX,
  ORGANIZATION_NAME_MAX,
  type Organization,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  closeOrganizationAction,
  createOrganizationAction,
  leaveOrganizationAction,
  updateOrganizationProfileAction,
} from '@/actions/organization.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';

const TEXTAREA =
  'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

function ProfileFields({
  state,
  organization,
}: {
  readonly state: ActionResult<unknown> | undefined;
  readonly organization?: Organization;
}): React.JSX.Element {
  const t = useTranslations('organizations.fields');
  return (
    <>
      <Input
        name="name"
        label={t('name')}
        required
        maxLength={ORGANIZATION_NAME_MAX}
        defaultValue={organization?.name ?? ''}
        error={fieldError(state, 'name')}
      />
      <div className="space-y-1.5">
        <label htmlFor="organization-description" className="type-label">
          {t('description')}
        </label>
        <textarea
          id="organization-description"
          name="description"
          rows={4}
          maxLength={ORGANIZATION_DESCRIPTION_MAX}
          defaultValue={organization?.description ?? ''}
          className={TEXTAREA}
        />
      </div>
    </>
  );
}

export function CreateOrganizationForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.create');
  const [state, action] = useActionState<ActionResult<never> | undefined, FormData>(
    createOrganizationAction,
    IDLE,
  );

  return (
    <form action={action} className="max-w-2xl space-y-4" data-testid="organization-create-form">
      {csrfField}
      <ProfileFields state={state} />
      <FormMessage state={state} />
      <Submit>{t('submit')}</Submit>
    </form>
  );
}

export function OrganizationProfileForm({
  organization,
  csrfField,
}: {
  readonly organization: Organization;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations');
  const [state, action] = useActionState<ActionResult<null> | undefined, FormData>(
    updateOrganizationProfileAction,
    IDLE,
  );

  return (
    <form action={action} className="max-w-2xl space-y-4" data-testid="organization-profile-form">
      {csrfField}
      <input type="hidden" name="organizationId" value={organization.id} />
      <ProfileFields state={state} organization={organization} />
      <FormMessage state={state} success={t('saved')} />
      <Submit>{t('profile.save')}</Submit>
    </form>
  );
}

export function CloseOrganizationForm({
  organizationId,
  csrfField,
}: {
  readonly organizationId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.manage');
  return (
    <ActionForm
      action={closeOrganizationAction}
      csrfField={csrfField}
      hidden={{ organizationId }}
      label={t('closeTitle')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('closeHint')}</p>
      <Checkbox name="confirm" label={t('confirmClose')} />
      <Submit variant="danger">{t('close')}</Submit>
    </ActionForm>
  );
}

/** The listing's own "leave the organization" (P101e) — on its team page, `permission.team.manage` there. */
export function LeaveOrganizationForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.listing');
  return (
    <ActionForm
      action={leaveOrganizationAction}
      csrfField={csrfField}
      hidden={{ businessId }}
      label={t('leave')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('leaveHint')}</p>
      <Checkbox name="confirm" label={t('confirm')} />
      <Submit variant="danger">{t('leave')}</Submit>
    </ActionForm>
  );
}
