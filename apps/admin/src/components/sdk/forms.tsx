'use client';

/**
 * SDK licences' forms and buttons (TASK-107j · `MON-4`). Each control is
 * drawn from the contracts' tables (`lib/sdk-licences.ts`), so a press the
 * service would refuse is not offered; the service still judges it, and its
 * refusal is shown here. Forms whose refusal is expected dispatch from
 * `onSubmit` (`useKeptForm`, P88e) and keep their boxes.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import {
  SDK_ENGINES,
  type SdkKey,
  type SdkLicence,
  type SdkLicenceAction,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createSdkLicenceAction,
  revokeSdkKeyAction,
  transitionSdkLicenceAction,
  updateSdkLicenceAction,
  type SdkSaved,
} from '@/actions/sdk.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  SDK_ENGINE_LABELS,
  SDK_LICENCE_ACTION_LABELS,
  sdkLicenceReasonNeededFor,
} from '@/lib/sdk-licences';

type Result = ActionResult<SdkSaved> | undefined;

/**
 * Issue a licence, or replace its terms (the licensee never changes).
 * `licensees` are the live business `integration` partners a licence may be
 * issued to (q1187).
 */
export function SdkLicenceForm({
  licence,
  licensees,
  csrfField,
}: {
  /** Absent to issue a new one. */
  readonly licence?: SdkLicence;
  readonly licensees?: readonly { readonly id: string; readonly label: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const issuing = licence === undefined;
  const { result, pending, formProps } = useKeptForm(
    issuing ? createSdkLicenceAction : updateSdkLicenceAction,
  );
  const id = issuing ? 'new-licence' : `licence-${licence.id}`;
  const enginesError = fieldErrorOf(result, 'engines');
  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={issuing ? 'Issue a licence' : `Terms of ${licence.name}`}
    >
      {csrfField}
      {issuing ? null : <input type="hidden" name="licenceId" value={licence.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        {issuing ? (
          <Select
            id={`${id}-partner`}
            name="partnerId"
            label="Licensee partner"
            options={(licensees ?? []).map((partner) => ({
              value: partner.id,
              label: partner.label,
            }))}
            hint={selectError(
              fieldErrorOf(result, 'partnerId'),
              'A live integration partner that is a business. Its dashboard mints the keys.',
            )}
          />
        ) : null}
        <Input
          id={`${id}-name`}
          name="name"
          label="Licence name"
          required
          maxLength={120}
          defaultValue={licence?.name}
          error={fieldErrorOf(result, 'name')}
        />
        <Input
          id={`${id}-rate`}
          name="rateLimitPerMinute"
          label="Calls a minute"
          type="number"
          min={1}
          max={100_000}
          required
          defaultValue={licence?.rateLimitPerMinute}
          hint="Shared by every key of the licence, across its engines."
          error={fieldErrorOf(result, 'rateLimitPerMinute')}
        />
        <Input
          id={`${id}-starts`}
          name="startsOn"
          label="First day (UTC)"
          type="date"
          required
          defaultValue={licence?.startsOn}
          error={fieldErrorOf(result, 'startsOn')}
        />
        <Input
          id={`${id}-ends`}
          name="endsOn"
          label="Last day (UTC)"
          type="date"
          defaultValue={licence?.endsOn ?? undefined}
          hint="Included. Empty for no end; extending a lapsed term brings the keys back."
          error={fieldErrorOf(result, 'endsOn')}
        />
      </div>
      <fieldset
        className="grid gap-2 rounded-card border border-border p-3"
        aria-describedby={enginesError === undefined ? undefined : `${id}-engines-error`}
      >
        <legend className="px-1 text-sm">Engines licensed</legend>
        {SDK_ENGINES.map((engine) => (
          <div key={engine} className="grid gap-0.5 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                name="engines"
                value={engine}
                defaultChecked={licence?.engines.includes(engine) ?? false}
                aria-describedby={`${id}-engine-${engine}`}
              />
              {SDK_ENGINE_LABELS[engine].label}
            </label>
            <span id={`${id}-engine-${engine}`} className="pl-6 font-mono text-foreground-muted">
              {SDK_ENGINE_LABELS[engine].route}
            </span>
          </div>
        ))}
        {enginesError === undefined ? null : (
          <span id={`${id}-engines-error`} role="alert" className="type-caption text-danger">
            {enginesError}
          </span>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          {issuing ? 'Issue licence' : 'Save terms'}
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/**
 * The moves `sdkLicenceMovesToDraw` offers. One form, so the reason box
 * (needed to suspend or end, `sdkLicenceActionNeedsReason`) goes with any press.
 */
export function SdkLicenceControls({
  licenceId,
  actions,
  csrfField,
}: {
  readonly licenceId: string;
  readonly actions: readonly SdkLicenceAction[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element | null {
  const { result, pending, formProps } = useKeptForm(transitionSdkLicenceAction);
  if (actions.length === 0) return null;
  const needing = sdkLicenceReasonNeededFor(actions);
  return (
    <form {...formProps} className="space-y-3" aria-label="Licence standing">
      {csrfField}
      <input type="hidden" name="licenceId" value={licenceId} />
      {needing.length > 0 ? (
        <TextareaField
          id={`standing-${licenceId}-reason`}
          name="reason"
          label="Reason"
          rows={2}
          maxLength={1000}
          hint={`Needed to ${needing
            .map((action) => SDK_LICENCE_ACTION_LABELS[action].label.toLowerCase())
            .join(' or ')}. The licensee reads it; it is kept in the audit log.`}
          error={fieldErrorOf(result, 'reason')}
        />
      ) : null}
      <ul className="space-y-2">
        {actions.map((action) => (
          <li key={action} className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              name="action"
              value={action}
              size="sm"
              variant={action === 'suspend' || action === 'end' ? 'secondary' : 'primary'}
              loading={pending}
            >
              {SDK_LICENCE_ACTION_LABELS[action].label}
            </Button>
            <span className="text-sm text-foreground-muted">
              {SDK_LICENCE_ACTION_LABELS[action].effect}
            </span>
          </li>
        ))}
      </ul>
      <FormMessage state={result} />
    </form>
  );
}

/** Revoke one live key. */
export function RevokeSdkKeyButton({
  sdkKey,
  csrfField,
}: {
  readonly sdkKey: SdkKey;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, act, acting] = useActionState<Result, FormData>(revokeSdkKeyAction, undefined);
  return (
    <form action={act} className="space-y-1" aria-label={`Revoke ${sdkKey.name}`}>
      {csrfField}
      <input type="hidden" name="licenceId" value={sdkKey.licenceId} />
      <input type="hidden" name="keyId" value={sdkKey.id} />
      <Button type="submit" size="sm" variant="secondary" loading={acting}>
        Revoke
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
