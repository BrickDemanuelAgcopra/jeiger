'use client';

/**
 * The `catalog_items` editor (`PROF-3`, `TAX-4`, feature map §35, §40).
 *
 * ## One editor, twelve catalogues
 *
 * `CONTENT_CATALOGS` lists prompts, photo prompts, interests, opening moves,
 * qualities, causes, looking-to, the question game, snooze statuses, report
 * reasons and the two review-feedback taxonomies. Every one of them is a keyed,
 * localised, ordered list of labels with a loose `metadata` bag, so twelve
 * screens would be twelve copies of the same four controls. The page picks a
 * catalogue; this edits whatever it is given.
 *
 * ## `catalog`, `key` and `locale` are identity and cannot be edited
 *
 * `CatalogItemUpdateSchema` leaves all three out, and the reason is stored
 * answers: a profile that recorded `interests: ['hiking']` would silently start
 * meaning something else if `hiking` could be renamed into another catalogue.
 * Adding a translation is therefore *adding a row*, not editing one — which is
 * why the add form is the only place a locale can be typed.
 *
 * ## Deleting is offered and disabling is recommended
 *
 * A disabled item stops being offered and keeps resolving for everybody who
 * already picked it. A deleted one does neither. The copy beside the delete
 * says so, because by the time somebody reads a runbook the row is gone.
 */

import { useActionState } from 'react';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { TAXONOMY_STATUSES, type CatalogItem, type ContentCatalog } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createCatalogItemAction,
  deleteCatalogItemAction,
  updateCatalogItemAction,
  type CatalogItemWriteResult,
} from '@/actions/taxonomy.actions';
import { FormMessage } from '@/components/form-message';

export function CatalogItemRow({
  item,
  canEdit,
  csrfField,
}: {
  readonly item: CatalogItem;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [saveState, saveAction, savePending] = useActionState<
    ActionResult<CatalogItemWriteResult> | undefined,
    FormData
  >(updateCatalogItemAction, undefined);

  const [deleteState, deleteAction, deletePending] = useActionState<
    ActionResult<{ id: string }> | undefined,
    FormData
  >(deleteCatalogItemAction, undefined);

  return (
    <article className="space-y-2 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{item.label}</h3>
          <p className="font-mono text-xs text-foreground-subtle">
            {item.key} · {item.locale} · position {item.position}
          </p>
        </div>
        <Badge mono size="sm" tone={item.status === 'active' ? 'success' : 'neutral'}>
          {item.status}
        </Badge>
      </header>

      {item.description === null ? null : (
        <p className="text-xs text-foreground-muted">{item.description}</p>
      )}

      {canEdit ? (
        <details className="space-y-3">
          <summary className="cursor-pointer text-xs text-foreground-muted">Edit</summary>

          <div className="space-y-3 pt-3">
            <form
              action={saveAction}
              className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5"
            >
              {csrfField}
              <input type="hidden" name="id" value={item.id} />
              <Input
                name="label"
                label="Label"
                defaultValue={item.label}
                containerClassName="lg:col-span-2"
                error={fieldError(saveState, 'label')}
              />
              <Input
                name="description"
                label="Description"
                defaultValue={item.description ?? ''}
                error={fieldError(saveState, 'description')}
              />
              <Input
                name="position"
                label="Position"
                type="number"
                min={0}
                mono
                defaultValue={item.position}
                error={fieldError(saveState, 'position')}
              />
              <Select
                name="status"
                label="Status"
                defaultValue={item.status}
                options={TAXONOMY_STATUSES.map((value) => ({ value, label: value }))}
              />
              <Input
                name="metadata"
                label="Metadata"
                mono
                defaultValue={JSON.stringify(item.metadata)}
                hint="Whatever this catalogue needs: a severity, a duration, a medium."
                containerClassName="lg:col-span-4"
                error={fieldError(saveState, 'metadata')}
              />
              <Button type="submit" loading={savePending}>
                Save
              </Button>
            </form>
            <FormMessage state={saveState} success="Saved." />

            <form action={deleteAction} className="flex flex-wrap items-center gap-3">
              {csrfField}
              <input type="hidden" name="id" value={item.id} />
              <Button type="submit" size="sm" variant="ghost" loading={deletePending}>
                Delete
              </Button>
              <span className="text-xs text-foreground-muted">
                Prefer <strong>disabled</strong>: it stops being offered and keeps resolving for
                everybody who already picked it. A delete does neither.
              </span>
            </form>
            <FormMessage state={deleteState} success="Deleted." />
          </div>
        </details>
      ) : null}
    </article>
  );
}

export function CreateCatalogItemForm({
  catalog,
  locale,
  csrfField,
}: {
  readonly catalog: ContentCatalog;
  /** Pre-filled from the screen's filter, because adding a translation is adding a row. */
  readonly locale: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<CatalogItemWriteResult> | undefined,
    FormData
  >(createCatalogItemAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="catalog" value={catalog} />

      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Input
          name="key"
          label="Key"
          required
          mono
          hint="Stable. Stored answers reference it, so it never changes."
          error={fieldError(state, 'key')}
        />
        <Input
          name="locale"
          label="Locale"
          required
          mono
          defaultValue={locale}
          hint="BCP-47. A translation is a second row with the same key."
          error={fieldError(state, 'locale')}
        />
        <Input
          name="label"
          label="Label"
          required
          containerClassName="lg:col-span-2"
          error={fieldError(state, 'label')}
        />
        <Input name="position" label="Position" type="number" min={0} mono defaultValue={0} />
        <Input
          name="description"
          label="Description"
          containerClassName="lg:col-span-2"
          error={fieldError(state, 'description')}
        />
        <Input
          name="metadata"
          label="Metadata"
          mono
          defaultValue="{}"
          containerClassName="lg:col-span-2"
          error={fieldError(state, 'metadata')}
        />
        <Button type="submit" loading={pending}>
          Add
        </Button>
      </div>

      <FormMessage state={state} success="Added." />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
