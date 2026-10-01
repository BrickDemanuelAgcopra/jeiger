'use client';

/**
 * Create an API application, or rename it and move it to another tier or
 * version (P93c · feature map §36 row 2, "applications … versions").
 *
 * The tiers offered are those on sale (`GET …/developer/plans`) and the
 * versions those `api.supported_versions` serves (the rules read), newest
 * first — never the contracts' wire ceilings. A pinned version the platform
 * stopped serving still shows as what it is, so saving an unrelated field does
 * not silently move the application.
 *
 * Dispatched from `onSubmit` inside a transition (P88e): a refused save keeps
 * what was typed.
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import type { ApiApplication, PublicApiPlan } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveApplication } from '@/actions/developer.actions';
import {
  DeveloperRefusal,
  FieldAlert,
  TEXTAREA,
  useFieldError,
} from '@/components/developer/developer-parts';
import { DEVELOPER_FIELDS as F, DEVELOPER_OWNER_FIELD } from '@/lib/developer-form';
import type { DeveloperOwner } from '@/lib/developer-nav';

export function ApplicationForm({
  owner,
  plans,
  versions,
  application,
  csrfField,
}: {
  /** A listing's portal or a Pro Network's (P100i). */
  readonly owner: DeveloperOwner;
  readonly plans: readonly Pick<PublicApiPlan, 'id' | 'name'>[];
  readonly versions: readonly { readonly value: string; readonly deprecated: boolean }[];
  /** The application being edited; absent for a new one. */
  readonly application?: ApiApplication;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('developer.applications');
  const ids = useId();
  const [state, dispatch] = useActionState<ActionResult<ApiApplication> | undefined, FormData>(
    saveApplication,
    IDLE,
  );
  const [pending, startSaving] = useTransition();
  const errorAt = useFieldError(state);
  const planOptions = plans.map((plan) => ({ value: plan.id, label: plan.name }));
  // A tier that is no longer on sale is still the one it is on.
  if (application !== undefined && !plans.some((plan) => plan.id === application.apiPlanId)) {
    planOptions.push({ value: application.apiPlanId, label: t('planOffSale') });
  }

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startSaving(() => dispatch(data));
      }}
      className="flex flex-col gap-4"
      data-testid={application === undefined ? 'application-create' : 'application-edit'}
      noValidate
    >
      {csrfField}
      <input type="hidden" name={DEVELOPER_OWNER_FIELD[owner.type]} value={owner.id} />
      {application === undefined ? null : (
        <input type="hidden" name="applicationId" value={application.id} />
      )}

      <Input
        name={F.name}
        label={t('name')}
        defaultValue={application?.name ?? ''}
        maxLength={80}
        required
        error={errorAt(F.name)}
        data-testid="application-name"
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-description`} className="text-sm font-medium">
          {t('description')}
        </label>
        <textarea
          id={`${ids}-description`}
          name={F.description}
          rows={2}
          maxLength={500}
          defaultValue={application?.description ?? ''}
          className={TEXTAREA}
          data-testid="application-description"
        />
        <FieldAlert message={errorAt(F.description)} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          name={F.apiPlanId}
          label={t('plan')}
          defaultValue={application?.apiPlanId ?? plans[0]?.id}
          options={planOptions}
          data-testid="application-plan"
        />
        <Select
          name={F.apiVersion}
          label={t('version')}
          hint={t('versionHint')}
          defaultValue={application?.apiVersion ?? versions[0]?.value}
          options={versions.map((version) => ({
            value: version.value,
            label: version.deprecated
              ? t('versionDeprecated', { version: version.value })
              : t('versionLabel', { version: version.value }),
          }))}
          data-testid="application-version"
        />
      </div>
      <FieldAlert message={errorAt(F.apiPlanId) ?? errorAt(F.apiVersion)} />

      <DeveloperRefusal state={state} ownerType={owner.type} testId="application-refusal" />
      <div>
        <Button type="submit" loading={pending} data-testid="application-save">
          {application === undefined ? t('create') : t('save')}
        </Button>
      </div>
    </form>
  );
}
