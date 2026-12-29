'use client';

/**
 * Categories, amenities and highlights — the three catalogue-driven parts of
 * the listing (`TAX-1`, `TAX-3`, feature map §7).
 *
 * ## Each attribute is its own form
 *
 * `PUT /businesses/:id/attributes/:attributeId` writes one answer, so twenty
 * amenities are twenty small writes rather than one large one. That is the
 * API's shape and it is the right one: a business ticking "outdoor seating"
 * should not resend nineteen other answers, and two people editing different
 * amenities at once should not overwrite each other.
 *
 * ## An empty answer removes the attribute
 *
 * `TAX-3` treats "not answered" and "answered no" as different facts — "we did
 * not say whether there is parking" is not "there is no parking" — so every
 * control has an empty state and choosing it issues a `DELETE`.
 *
 * ## Highlights ship with an empty vocabulary
 *
 * `business.highlight_keys` defaults to `[]` because feature map §7 gives the
 * Super Admin "highlight definitions" and names not one of them. Until an
 * administrator writes the list there is nothing to select, and the screen says
 * that rather than rendering an empty multi-select somebody will file a bug
 * about.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import {
  highlightLabel,
  type AttributeGroupWithAttributes,
  type Category,
} from '@jeiger/contracts';
import { Button, Checkbox, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  setAttributeAction,
  setCategoriesAction,
  setHighlightsAction,
} from '@/actions/listing.actions';
import {
  CategoryChecklist,
  categoryPathOf,
  useCategoryChecklistLabels,
} from '@/components/category-checklist';
import { FormMessage } from '@/components/form-message';
import { EmptyNotice } from '@/components/panel';
import { useCappedSelection } from '@/lib/capped-selection';

export function CategoryForm({
  businessId,
  categories,
  selectedIds,
  primaryId,
  csrfField,
  readOnly,
  maxCategories,
}: {
  readonly businessId: string;
  readonly categories: readonly Category[];
  readonly selectedIds: readonly string[];
  readonly primaryId: string | null;
  /** `catalog.max_categories_per_business`, read from the API (TASK-271). */
  readonly maxCategories: number;
  readonly csrfField: React.ReactNode;
  readonly readOnly: boolean;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(setCategoriesAction, IDLE);
  const picked = useCappedSelection(maxCategories, selectedIds, primaryId);
  const nameOf = (id: string): string => categoryPathOf(categories, id);
  const pickerLabels = useCategoryChecklistLabels();

  if (categories.length === 0) {
    return <EmptyNotice>{tApp('none')}</EmptyNotice>;
  }

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />

      <fieldset disabled={readOnly} className="space-y-4">
        <p className="type-caption text-foreground-muted">
          {t('categoriesHint', { max: maxCategories })}
        </p>
        <CategoryChecklist
          categories={categories}
          picked={picked}
          name="categoryIds"
          labels={pickerLabels}
        />
        <output aria-live="polite" className="block text-sm text-foreground-muted">
          {picked.over
            ? t('categoriesOver', { count: picked.selected.length, max: maxCategories })
            : t('categoriesCount', { count: picked.selected.length, max: maxCategories })}
        </output>

        {/* Only the ticked ones: a primary that is not one of them is refused. */}
        <Select
          name="primaryCategoryId"
          label={t('primaryCategory')}
          value={picked.primary ?? ''}
          onChange={(value) => picked.choosePrimary(value)}
          options={picked.selected.map((id) => ({ value: id, label: nameOf(id) }))}
        />
      </fieldset>

      <FormMessage state={state} success={tApp('saved')} />
      {readOnly ? null : (
        <Button type="submit" loading={pending}>
          {tApp('save')}
        </Button>
      )}
    </form>
  );
}

export function AttributeForms({
  businessId,
  groups,
  answers,
  csrfField,
  readOnly,
}: {
  readonly businessId: string;
  readonly groups: readonly AttributeGroupWithAttributes[];
  readonly answers: readonly { attributeId: string; value: unknown }[];
  readonly csrfField: React.ReactNode;
  readonly readOnly: boolean;
}): React.JSX.Element {
  const tApp = useTranslations('app');

  if (groups.length === 0) return <EmptyNotice>{tApp('none')}</EmptyNotice>;

  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.id} className="space-y-3">
          <h3 className="type-label">{group.label}</h3>
          {group.attributes.map((attribute) => (
            <AttributeForm
              key={attribute.id}
              businessId={businessId}
              attribute={attribute}
              answer={answers.find((entry) => entry.attributeId === attribute.id)?.value}
              csrfField={csrfField}
              readOnly={readOnly}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function AttributeForm({
  businessId,
  attribute,
  answer,
  csrfField,
  readOnly,
}: {
  readonly businessId: string;
  readonly attribute: AttributeGroupWithAttributes['attributes'][number];
  readonly answer: unknown;
  readonly csrfField: React.ReactNode;
  readonly readOnly: boolean;
}): React.JSX.Element {
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(setAttributeAction, IDLE);

  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="attributeId" value={attribute.id} />
      <input type="hidden" name="type" value={attribute.type} />

      <fieldset disabled={readOnly} className="min-w-0 flex-1">
        <AttributeControl attribute={attribute} answer={answer} emptyLabel={tApp('none')} />
      </fieldset>

      {readOnly ? null : (
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          {tApp('save')}
        </Button>
      )}
      <FormMessage state={state} />
    </form>
  );
}

/**
 * The control for one attribute, shaped by its `TAX-3` type.
 *
 * Every variant has an empty option, which is what makes "unset it" reachable —
 * see the header. A `multi_select` uses checkboxes rather than a multiple
 * `<select>`, which is unusable on a phone and invisible about what is selected.
 */
function AttributeControl({
  attribute,
  answer,
  emptyLabel,
}: {
  readonly attribute: AttributeGroupWithAttributes['attributes'][number];
  readonly answer: unknown;
  readonly emptyLabel: string;
}): React.JSX.Element {
  if (attribute.type === 'boolean') {
    return (
      <Select
        name="value"
        label={attribute.label}
        defaultValue={answer === undefined ? '' : String(answer === true)}
        options={[
          { value: '', label: emptyLabel },
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ]}
      />
    );
  }

  if (attribute.type === 'multi_select') {
    const selected = Array.isArray(answer) ? (answer as string[]) : [];
    return (
      <div className="space-y-2">
        <p className="type-label">{attribute.label}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {attribute.options.map((option) => (
            <Checkbox
              key={option.id}
              name="value"
              value={option.id}
              label={option.label}
              defaultChecked={selected.includes(option.id)}
            />
          ))}
        </div>
      </div>
    );
  }

  if (attribute.type === 'single_select') {
    return (
      <Select
        name="value"
        label={attribute.label}
        defaultValue={typeof answer === 'string' ? answer : ''}
        options={[
          { value: '', label: emptyLabel },
          ...attribute.options.map((option) => ({ value: option.id, label: option.label })),
        ]}
      />
    );
  }

  // `number` and `text`, which are one input apart.
  return (
    <label className="block space-y-1.5">
      <span className="type-label block">{attribute.label}</span>
      <input
        name="value"
        type={attribute.type === 'number' ? 'number' : 'text'}
        defaultValue={
          typeof answer === 'string' || typeof answer === 'number' ? String(answer) : ''
        }
        className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground"
      />
    </label>
  );
}

/**
 * The listing's highlights, chosen from `business.highlight_keys` (TASK-325 ·
 * `PAGE-2`; feature map §7 "Select highlights").
 *
 * Every option the vocabulary offers, ticked when held. A key the listing
 * holds that has since left the vocabulary is still listed and ticked, so
 * saving the form does not silently drop it — unticking it does. The write is
 * the plan's to allow (`@Requires('highlights')`); a refusal is shown here in
 * the API's words rather than guessed in advance, for the reason the branding
 * panel gives.
 */
export function HighlightsForm({
  businessId,
  options,
  selected,
  csrfField,
}: {
  readonly businessId: string;
  readonly options: readonly string[];
  readonly selected: readonly string[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(setHighlightsAction, IDLE);
  const held = new Set(selected);
  const offered = [...new Set([...options, ...selected])];

  return (
    <form action={action} className="space-y-3" data-testid="highlights-form">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <fieldset className="space-y-2">
        <legend className="text-sm text-foreground-muted">{t('highlightsHint')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {offered.map((key) => (
            <Checkbox
              key={key}
              name="highlights"
              value={key}
              defaultChecked={held.has(key)}
              label={highlightLabel(key)}
            />
          ))}
        </div>
      </fieldset>
      <FormMessage state={state} success={t('highlightsSaved')} />
      <Button type="submit" loading={pending}>
        {t('highlightsSave')}
      </Button>
    </form>
  );
}
