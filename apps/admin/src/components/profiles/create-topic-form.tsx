'use client';

/** Add a topic (`TAX-2`). Four fields; the taxonomy is open, unlike the field catalogue. */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { createTopicAction, type TopicWriteResult } from '@/actions/taxonomy.actions';
import { FormMessage } from '@/components/form-message';

export function CreateTopicForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<TopicWriteResult> | undefined,
    FormData
  >(createTopicAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Input name="name" label="Name" required error={fieldError(state, 'name')} />
        <Input
          name="slug"
          label="Slug"
          required
          mono
          hint="Lower-case, hyphenated, unique."
          error={fieldError(state, 'slug')}
        />
        <Input name="description" label="Description" error={fieldError(state, 'description')} />
        <Select
          name="status"
          label="Status"
          defaultValue="active"
          options={[
            { value: 'active', label: 'active' },
            { value: 'disabled', label: 'disabled' },
          ]}
        />
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" loading={pending}>
          Add topic
        </Button>
        <span className="text-xs text-foreground-muted">
          Before adding one, check whether an existing topic means the same thing — near-duplicates
          are what the merge control exists to undo, and undoing is harder than not creating.
        </span>
      </div>
      <FormMessage state={state} success="Added." />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
