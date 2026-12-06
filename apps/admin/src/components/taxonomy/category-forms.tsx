'use client';

/**
 * Creating and editing a category (`TAX-1`, feature map §3).
 *
 * ## A root states its kind; a child states its parent. Never both
 *
 * `CategoryCreateSchema` refuses both together, because a subtree under a
 * parent of another kind is a category that appears on the wrong surface. The
 * form draws one picker with "— a root —" at the top and a kind beside it, and
 * the action resolves the exclusion — so the refusal is one an operator cannot
 * reach rather than one they have to read.
 *
 * ## Neither can be changed afterwards
 *
 * `CategoryUpdateSchema` has neither `kind` nor `parentId`: re-parenting a
 * category silently re-files every business under it. Moving one is a delete
 * and a create, which is a decision somebody makes deliberately.
 *
 * ## `status` is what decides whether a consumer sees it
 *
 * A category created `active` is in the public filter list immediately. One
 * created `disabled` is in the admin table and in nobody's filters, which is
 * the state somebody staging a taxonomy change wants — and the state that
 * otherwise reads as "my category did not save".
 */

import { useActionState, useState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { CATEGORY_KINDS, TAXONOMY_STATUSES, type Category } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createCategoryAction,
  updateCategoryAction,
  type CategoryWriteResult,
} from '@/actions/taxonomy.actions';
import { FormMessage } from '@/components/form-message';

export function CreateCategoryForm({
  parents,
  csrfField,
}: {
  /** Every category, for the parent picker. */
  readonly parents: readonly Category[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<CategoryWriteResult> | undefined,
    FormData
  >(createCategoryAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}

      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input name="name" label="Name" required error={fieldError(state, 'name')} />
        <Input
          name="slug"
          label="Slug"
          required
          mono
          hint="Lower-case and hyphenated. Unique."
          error={fieldError(state, 'slug')}
        />
        <Select
          name="parentId"
          label="Parent"
          defaultValue=""
          options={[{ value: '', label: '— a root category —' }, ...parentOptions(parents)]}
          hint="A child inherits its parent's kind."
        />
        <Select
          name="kind"
          label="Kind (roots only)"
          options={CATEGORY_KINDS.map((value) => ({ value, label: value }))}
          hint="Ignored when a parent is chosen — a child cannot state one."
        />
        <Input
          name="synonyms"
          label="Synonyms"
          hint="Comma-separated. Search matches on these too."
          error={fieldError(state, 'synonyms')}
        />
        <Select
          name="status"
          label="Status"
          defaultValue="active"
          options={TAXONOMY_STATUSES.map((value) => ({ value, label: value }))}
          hint="Only an active category reaches a consumer's filters."
        />
      </div>

      <Button type="submit" loading={pending}>
        Create category
      </Button>

      <FormMessage
        state={state}
        success={
          state?.ok === true
            ? state.data.status === 'active'
              ? `Created. "${state.data.name}" is in the public category list now.`
              : `Created as ${state.data.status} — it is in this table and in nobody's filters until it is active.`
            : undefined
        }
      />
    </form>
  );
}

export function CategoryRow({
  category,
  parentName,
  canEdit,
  publiclyVisible,
  csrfField,
}: {
  readonly category: Category;
  /** The parent's name, or `null` for a root (or a parent not in the list). */
  readonly parentName: string | null;
  readonly canEdit: boolean;
  /** Whether `/taxonomy/categories` — the consumer filter list — offers it. */
  readonly publiclyVisible: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<CategoryWriteResult> | undefined,
    FormData
  >(updateCategoryAction, undefined);
  // TASK-273: the form mounts only once the fold is opened — a page of a few
  // thousand rows cannot hold a live form each (TASK-161's rule).
  const [open, setOpen] = useState(false);

  return (
    <article className="space-y-2 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{category.name}</h3>
          <p className="font-mono text-xs text-foreground-subtle">
            {category.slug} · {category.kind}
            {category.parentId === null ? ' · root' : ''}
            {parentName === null ? '' : ` · under ${parentName}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={`rounded-pill px-2 py-0.5 font-mono text-xs ${
              category.status === 'active'
                ? 'bg-success/10 text-success'
                : 'bg-surface-muted text-foreground-muted'
            }`}
          >
            {category.status}
          </span>
          <span
            className={`rounded-pill px-2 py-0.5 font-mono text-xs ${
              publiclyVisible
                ? 'bg-surface-muted text-foreground-muted'
                : 'bg-warning/10 text-warning'
            }`}
          >
            {publiclyVisible ? 'in consumer filters' : 'not offered publicly'}
          </span>
        </div>
      </header>

      {canEdit ? (
        <details onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-xs text-foreground-muted">Edit</summary>
          {open ? (
            <form
              action={action}
              className="grid items-end gap-3 pt-3 sm:grid-cols-2 lg:grid-cols-5"
            >
              {csrfField}
              <input type="hidden" name="id" value={category.id} />
              <Input
                name="name"
                label="Name"
                defaultValue={category.name}
                error={fieldError(state, 'name')}
              />
              <Input
                name="slug"
                label="Slug"
                mono
                defaultValue={category.slug}
                error={fieldError(state, 'slug')}
              />
              <Input
                name="icon"
                label="Icon"
                mono
                defaultValue={category.icon ?? ''}
                error={fieldError(state, 'icon')}
              />
              <Input
                name="synonyms"
                label="Synonyms"
                defaultValue={category.synonyms.join(', ')}
                error={fieldError(state, 'synonyms')}
              />
              <Select
                name="status"
                label="Status"
                defaultValue={category.status}
                options={TAXONOMY_STATUSES.map((value) => ({ value, label: value }))}
              />
              <div className="lg:col-span-5">
                <Button type="submit" loading={pending}>
                  Save
                </Button>
                <FormMessage state={state} success="Saved." />
                <p className="pt-1 text-xs text-foreground-muted">
                  Kind and parent are not editable: re-parenting a category re-files every business
                  under it, so moving one is a delete and a create.
                </p>
              </div>
            </form>
          ) : null}
        </details>
      ) : null}
    </article>
  );
}

/**
 * The parent picker's options: the roots first, then each kind labelled by its
 * root ("Sports & Recreation › Bowling Alleys"), since names repeat across
 * roots and kinds (TASK-273: Yelp files Hotels under two groups).
 */
function parentOptions(parents: readonly Category[]): { value: string; label: string }[] {
  const byId = new Map(parents.map((row) => [row.id, row]));
  const labelled = parents.map((row) => {
    const parent = row.parentId === null ? undefined : byId.get(row.parentId);
    return {
      value: row.id,
      label: `${parent === undefined ? '' : `${parent.name} › `}${row.name} (${row.kind})`,
      root: row.parentId === null,
    };
  });
  return labelled
    .toSorted(
      (left, right) =>
        Number(right.root) - Number(left.root) || left.label.localeCompare(right.label),
    )
    .map(({ value, label }) => ({ value, label }));
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
