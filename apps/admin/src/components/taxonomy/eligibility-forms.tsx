'use client';

/**
 * Writing a per-category eligibility rule (`TAX-4`) — TASK-242.
 *
 * The rules decide `can()` step 3 for the five capabilities `TAX-4` names, and
 * since TASK-242 also which sections a business dashboard draws (PRD §12
 * q1349). Any `eligible` rule for a capability makes it an allow-list: only
 * the categories named (and the categories beneath them) keep it. The most
 * specific category on a listing's path wins.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { CATEGORY_ELIGIBILITY_KEYS, type Category } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  removeCategoryEligibilityAction,
  setCategoryEligibilityAction,
} from '@/actions/taxonomy.actions';
import { FormMessage } from '@/components/form-message';

/** What each capability is, in the words an operator reads. */
const KEY_LABELS: Readonly<Record<(typeof CATEGORY_ELIGIBILITY_KEYS)[number], string>> = {
  raq: 'raq — request a quote (Quotes)',
  reservations: 'reservations — table booking (Reservations, Menus)',
  portfolio: 'portfolio — portfolio (Portfolio)',
  receptionist: 'receptionist — AI receptionist',
  'venue.book': 'venue.book — event venue (Venue, Bookings)',
};

export function SetEligibilityForm({
  categories,
  csrfField,
}: {
  /** Business categories, for the picker. */
  readonly categories: readonly Category[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ readonly id: string }> | undefined,
    FormData
  >(setCategoryEligibilityAction, undefined);

  return (
    <form action={action} className="space-y-3" data-testid="eligibility-form">
      {csrfField}
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          name="categoryId"
          label="Category"
          options={categories.map((category) => ({ value: category.id, label: category.name }))}
          hint="A rule on a root covers every category beneath it."
        />
        <Select
          name="featureKey"
          label="Capability"
          options={CATEGORY_ELIGIBILITY_KEYS.map((key) => ({ value: key, label: KEY_LABELS[key] }))}
        />
        <Select
          name="enabled"
          label="Decision"
          defaultValue="true"
          options={[
            { value: 'true', label: 'eligible' },
            { value: 'false', label: 'not eligible' },
          ]}
          hint="Any eligible rule makes the capability an allow-list."
        />
        <Input name="note" label="Note" hint="Optional, for the next person." />
      </div>
      <Button type="submit" loading={pending}>
        Save rule
      </Button>
      <FormMessage state={state} success={state?.ok === true ? 'Saved.' : undefined} />
    </form>
  );
}

export function RemoveEligibilityButton({
  id,
  csrfField,
}: {
  readonly id: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    removeCategoryEligibilityAction,
    undefined,
  );
  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="secondary" size="sm" loading={pending}>
        Remove
      </Button>
      {state?.ok === false ? <FormMessage state={state} /> : null}
    </form>
  );
}
