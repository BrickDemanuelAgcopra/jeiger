'use client';

/**
 * Bee's cohort manager (TASK-105d · `DATE-7`): the invite list and the
 * countries, which are `bee_pilot`'s own flag targeting — so each write asks
 * `permission.flag.edit` and the API audits it as a flag write. The page
 * stays where it is and re-reads the list after each.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  inviteToBeeAction,
  setBeeCountriesAction,
  uninviteFromBeeAction,
  type CohortSaved,
} from '@/actions/bee.actions';
import { FormMessage } from '@/components/form-message';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';

type Result = ActionResult<CohortSaved> | undefined;

export function BeeInviteForm({
  csrfField,
  max,
}: {
  readonly csrfField: React.ReactNode;
  readonly max: number;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(inviteToBeeAction);
  return (
    <form {...formProps} className="space-y-3" aria-label="Invite people">
      {csrfField}
      <TextareaField
        id="bee-invite-ids"
        name="userIds"
        label="Account ids"
        rows={3}
        mono
        hint={`One to a hundred at a time, one per line or separated by commas. At most ${max} on the list in all.`}
        error={fieldErrorOf(result, 'userIds')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Invite
        </Button>
        <FormMessage
          state={result}
          success={
            result?.ok === true ? `Invited. ${result.data.members} on the list now.` : undefined
          }
        />
      </div>
    </form>
  );
}

export function BeeCountriesForm({
  csrfField,
  countries,
}: {
  readonly csrfField: React.ReactNode;
  readonly countries: readonly string[];
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(setBeeCountriesAction);
  return (
    <form {...formProps} className="flex flex-wrap items-end gap-3" aria-label="Pilot countries">
      {csrfField}
      <Input
        id="bee-countries"
        name="countries"
        label="Countries"
        mono
        containerClassName="min-w-64"
        defaultValue={countries.join(', ')}
        hint="ISO codes, e.g. US, GB. Empty: no country restriction — the pilot runs wherever the invite list reaches."
        error={fieldErrorOf(result, 'countries')}
      />
      <Button type="submit" size="sm" loading={pending}>
        Save countries
      </Button>
      <FormMessage state={result} success="Saved." />
    </form>
  );
}

export function BeeUninviteForm({
  csrfField,
  userId,
  name,
}: {
  readonly csrfField: React.ReactNode;
  readonly userId: string;
  readonly name: string;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(
    uninviteFromBeeAction,
    undefined,
  );
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      {csrfField}
      <input type="hidden" name="userId" value={userId} />
      <Button
        type="submit"
        size="sm"
        variant="ghost"
        loading={pending}
        aria-label={`Take ${name} off the list`}
      >
        Take off
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
