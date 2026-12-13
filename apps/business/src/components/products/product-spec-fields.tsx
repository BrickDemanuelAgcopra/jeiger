'use client';

/**
 * The product editor's "Product type" box and that type's specification
 * fields (TASK-292 · `BIZ-12` A, PDD §8.15).
 *
 * The box follows the category: it offers the types linked to the category or
 * its root (`productTypesForCategory`, the API's rule), and a type no longer
 * offered after a category change is cleared. Each field is drawn by its input
 * — a number with a unit box for a quantity, a date box, checkboxes for a
 * multi-select, and a select with "Other…" and a typed value where the field
 * takes one. `parseSpecFields` reads them back; a required field is marked, and
 * checked by the API only when the product is published.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Category, ProductSpec, ProductSpecField, ProductType } from '@jeiger/contracts';
import { Checkbox, Input, Select } from '@jeiger/ui';

import { SPEC_OTHER, productTypesForCategory } from '@/lib/product-form';

export function ProductSpecFields({
  types,
  categories,
  categoryId,
  savedTypeId,
  savedSpecs,
  typeError,
  specErrors,
  onTypeChosen,
}: {
  readonly types: readonly ProductType[];
  readonly categories: readonly Category[];
  readonly categoryId: string;
  readonly savedTypeId: string | null;
  readonly savedSpecs: readonly ProductSpec[];
  readonly typeError?: string | undefined;
  /** A sentence per field key the last save refused. */
  readonly specErrors: ReadonlyMap<string, string>;
  /** TASK-296: the editor follows the chosen type (a service asks other boxes). */
  readonly onTypeChosen?: (typeId: string) => void;
}): React.JSX.Element {
  const t = useTranslations('products');
  const offered = productTypesForCategory(types, categories, categoryId);
  const [chosen, setChosen] = useState(savedTypeId ?? '');
  // A type the new category does not offer is not kept (the API would refuse it).
  const typeId = offered.some((type) => type.id === chosen) ? chosen : '';
  const type = offered.find((candidate) => candidate.id === typeId);
  const saved = new Map(
    typeId !== '' && typeId === savedTypeId ? savedSpecs.map((spec) => [spec.key, spec]) : [],
  );

  return (
    <div className="space-y-4" data-testid="product-type-section">
      <Select
        key={`${categoryId}:${typeId}`}
        name="productTypeId"
        label={t('productType')}
        hint={offered.length === 0 ? t('productTypeNoneOffered') : t('productTypeHint')}
        defaultValue={typeId}
        onChange={(value) => {
          setChosen(value);
          onTypeChosen?.(value);
        }}
        disabled={offered.length === 0}
        options={[
          { value: '', label: t('productTypeNone') },
          ...offered.map((candidate) => ({ value: candidate.id, label: candidate.label })),
        ]}
        {...(typeError === undefined
          ? {}
          : { 'aria-invalid': true, 'aria-describedby': 'product-productTypeId-error' })}
      />
      {/* A disabled select posts nothing; the empty choice must still reach the API. */}
      {offered.length === 0 ? <input type="hidden" name="productTypeId" value="" /> : null}
      {typeError === undefined ? null : (
        <span id="product-productTypeId-error" role="alert" className="type-caption text-danger">
          {typeError}
        </span>
      )}

      {type === undefined || type.fields.length === 0 ? null : (
        <fieldset className="space-y-3" data-testid="product-spec-fields">
          <legend className="type-label">{t('specifications')}</legend>
          {type.fields.map((field) => (
            <SpecField
              key={`${type.id}:${field.key}`}
              field={field}
              saved={saved.get(field.key)}
              error={specErrors.get(field.key)}
            />
          ))}
        </fieldset>
      )}
    </div>
  );
}

function SpecField({
  field,
  saved,
  error,
}: {
  readonly field: ProductSpecField;
  readonly saved: ProductSpec | undefined;
  readonly error: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('products');
  const name = `spec.${field.key}`;
  const errorId = `product-spec-${field.key}-error`;
  const label = field.required ? `${field.label} *` : field.label;
  const hint = field.required ? t('specRequired') : undefined;
  const invalid = error === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': errorId };
  const value = saved?.value;
  const message =
    error === undefined ? null : (
      <span id={errorId} role="alert" className="type-caption text-danger">
        {error}
      </span>
    );

  const control = ((): React.JSX.Element => {
    switch (field.input) {
      case 'number':
        return (
          <Input
            name={name}
            label={label}
            hint={hint}
            inputMode="decimal"
            defaultValue={typeof value === 'number' ? String(value) : ''}
            error={error}
          />
        );
      case 'quantity': {
        const quantity =
          typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
        return (
          <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
            <Input
              name={name}
              label={label}
              hint={hint}
              inputMode="decimal"
              defaultValue={quantity === undefined ? '' : String(quantity.amount)}
              error={error}
            />
            <Select
              name={`specUnit.${field.key}`}
              label={t('specUnit', { label: field.label })}
              defaultValue={quantity?.unit ?? field.units[0] ?? ''}
              options={field.units.map((unit) => ({ value: unit, label: unit }))}
            />
          </div>
        );
      }
      case 'date':
        return (
          <Input
            name={name}
            type="date"
            label={label}
            hint={hint}
            defaultValue={typeof value === 'string' ? value : ''}
            error={error}
          />
        );
      case 'boolean':
        return (
          <>
            <Select
              name={name}
              label={label}
              hint={hint}
              defaultValue={value === true ? 'true' : value === false ? 'false' : ''}
              options={[
                { value: '', label: t('specUnset') },
                { value: 'true', label: t('specYes') },
                { value: 'false', label: t('specNo') },
              ]}
              {...invalid}
            />
            {message}
          </>
        );
      case 'single_select':
        return <SingleSelect field={field} label={label} hint={hint} value={value} error={error} />;
      case 'multi_select': {
        const held = Array.isArray(value) ? value : [];
        const custom = held.filter(
          (choice) => !field.options.some((option) => option.key === choice),
        );
        return (
          <fieldset className="space-y-2" {...invalid}>
            <legend className="type-caption text-foreground-muted">{label}</legend>
            {hint === undefined ? null : (
              <p className="type-caption text-foreground-muted">{hint}</p>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              {field.options.map((option) => (
                <Checkbox
                  key={option.key}
                  name={name}
                  value={option.key}
                  label={option.label}
                  defaultChecked={held.includes(option.key)}
                />
              ))}
            </div>
            {field.allowCustom ? (
              <Input
                name={`specCustom.${field.key}`}
                label={t('specOtherMulti', { label: field.label })}
                defaultValue={custom.join(', ')}
              />
            ) : null}
            {message}
          </fieldset>
        );
      }
      case 'text':
        return (
          <Input
            name={name}
            label={label}
            hint={hint}
            defaultValue={typeof value === 'string' ? value : ''}
            error={error}
          />
        );
    }
  })();

  return (
    <div>
      <input type="hidden" name={`specInput.${field.key}`} value={field.input} />
      {control}
    </div>
  );
}

function SingleSelect({
  field,
  label,
  hint,
  value,
  error,
}: {
  readonly field: ProductSpecField;
  readonly label: string;
  readonly hint: string | undefined;
  readonly value: ProductSpec['value'] | undefined;
  readonly error: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('products');
  const held = typeof value === 'string' ? value : '';
  const isOption = field.options.some((option) => option.key === held);
  const initial = held === '' || isOption ? held : SPEC_OTHER;
  const [choice, setChoice] = useState(initial);
  const errorId = `product-spec-${field.key}-error`;

  return (
    <div className="space-y-2">
      <Select
        name={`spec.${field.key}`}
        label={label}
        hint={hint}
        defaultValue={initial}
        onChange={setChoice}
        options={[
          { value: '', label: t('specUnset') },
          ...field.options.map((option) => ({ value: option.key, label: option.label })),
          ...(field.allowCustom ? [{ value: SPEC_OTHER, label: t('specOther') }] : []),
        ]}
        {...(error === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': errorId })}
      />
      {field.allowCustom && choice === SPEC_OTHER ? (
        <Input
          name={`specCustom.${field.key}`}
          label={t('specOtherValue', { label: field.label })}
          defaultValue={isOption ? '' : held}
        />
      ) : null}
      {error === undefined ? null : (
        <span id={errorId} role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </div>
  );
}
