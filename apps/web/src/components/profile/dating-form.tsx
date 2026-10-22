'use client';

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import type { ProfileFieldValueView } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { saveProfileField } from '@/actions/profile.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import type { FormField, FormSection } from '@/lib/profile-form';
import { isAnswered } from '@/lib/profile-form';

export interface DatingFormProps {
  readonly sections: readonly FormSection[];
  /** The caller's current answers, keyed by field key. */
  readonly values: Readonly<Record<string, unknown>>;
  readonly csrf: string;
}

/**
 * `PROF-2`'s dating extension, generated from the catalogue.
 *
 * Nothing here knows what a field *means*. `lib/profile-form.ts` turned each
 * catalogue row into a control kind, a set of choices and a cap, and this
 * renders those — so a field an administrator adds tomorrow appears with no
 * deployment, and one they rename disappears the same way.
 *
 * ## One field saves at a time
 *
 * `PUT /me/profile/fields/:key` takes one answer, because each is validated
 * against a different row and "a partial failure in a batch would leave a
 * client unable to say which answer was refused". So each field is its own
 * `<form>` with its own submit, and a refusal lands on the field it belongs to.
 *
 * ## A field with no options says so
 *
 * Every seeded options list ships empty and nothing seeds the catalogues, so on
 * a fresh installation most of these render as a line of text rather than as a
 * control. An empty `<select>` would be a thing you can focus, cannot use, and
 * are not told why.
 */
export function DatingForm({ sections, values, csrf }: DatingFormProps): React.JSX.Element {
  const t = useTranslations('profile.dating');

  if (sections.length === 0) {
    return <p className="type-body-sm text-foreground-muted">{t('noFields')}</p>;
  }

  return (
    <div className="flex flex-col gap-8">
      {sections.map((section) => (
        <section
          key={section.section}
          aria-labelledby={`section-${section.section}`}
          className={glassPanel('p-5 sm:p-6')}
        >
          <h3 id={`section-${section.section}`} className="type-h3 mb-3">
            {t.has(`sections.${section.section}`)
              ? t(`sections.${section.section}`)
              : section.section}
          </h3>

          <div className="flex flex-col gap-4">
            {section.fields.map((field) => (
              <FieldRow
                key={field.field.key}
                field={field}
                value={values[field.field.key]}
                csrf={csrf}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function FieldRow({
  field,
  value,
  csrf,
}: {
  readonly field: FormField;
  readonly value: unknown;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('profile.dating');
  const controlId = useId();
  const [result, formAction, pending] = useActionState(saveProfileField, undefined);

  const answered = isAnswered(
    result?.ok === true ? (result.data as ProfileFieldValueView).value : value,
  );

  if (field.kind === 'uncatalogued') {
    return (
      <div className="rounded-lg border border-border border-dashed p-3">
        <p className="type-caption text-foreground">{field.field.label}</p>
        <p className="type-body-sm text-foreground-muted">
          {field.catalog === null ? t('noOptions') : t('noCatalogue', { catalog: field.catalog })}
        </p>
      </div>
    );
  }

  if (field.kind === 'external') {
    return (
      <div className="rounded-lg border border-border p-3">
        <p className="type-caption text-foreground">{field.field.label}</p>
        <p className="type-body-sm text-foreground-muted">{t('externalHint')}</p>
      </div>
    );
  }

  if (field.kind === 'composite') {
    // `prompts`, `photo_prompts` and `opening_moves` are a repeating pair of a
    // catalogued prompt and a written response, capped by `maxSelections`. The
    // editor for them is its own surface and is not this one: rendering three
    // half-built pair editors here would be worse than saying where it lives.
    return (
      <div className="rounded-lg border border-border p-3">
        <p className="type-caption text-foreground">{field.field.label}</p>
        <p className="type-body-sm text-foreground-muted">
          {t('compositePending', { max: field.maxSelections ?? 0 })}
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="fieldKey" value={field.field.key} />

      <Control id={controlId} field={field} value={value} />

      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? t('saving') : t('save')}
        </Button>

        {field.required ? (
          <span className="type-caption text-foreground-subtle">{t('required')}</span>
        ) : null}
        {answered ? <span className="type-caption text-success">{t('answered')}</span> : null}
        {field.field.sensitive ? (
          <span className="type-caption text-foreground-subtle">{t('sensitive')}</span>
        ) : null}
      </div>

      <FormError result={result} />
    </form>
  );
}

/**
 * The control itself.
 *
 * Every kind writes its answer into one hidden `value` field as JSON, because
 * the nine field types are not one shape and one action serves all of them.
 */
function Control({
  id,
  field,
  value,
}: {
  readonly id: string;
  readonly field: FormField;
  readonly value: unknown;
}): React.JSX.Element {
  const t = useTranslations('profile.dating');
  const [draft, setDraft] = useState<unknown>(value ?? (field.maxSelections === 1 ? '' : []));

  const encoded = JSON.stringify(draft ?? null);

  if (field.kind === 'date' || field.kind === 'text' || field.kind === 'number') {
    return (
      <>
        <input type="hidden" name="value" value={encoded} />
        <Input
          id={id}
          label={field.field.label}
          type={field.kind === 'date' ? 'date' : field.kind === 'number' ? 'number' : 'text'}
          value={typeof draft === 'string' || typeof draft === 'number' ? String(draft) : ''}
          {...(field.field.unit === null ? {} : { trailing: field.field.unit })}
          onChange={(event) => {
            setDraft(
              field.kind === 'number'
                ? Number(event.currentTarget.value)
                : event.currentTarget.value,
            );
          }}
        />
      </>
    );
  }

  if (field.kind === 'choice' || field.kind === 'choice-long') {
    const selected = typeof draft === 'string' ? draft : '';
    return (
      <>
        <input type="hidden" name="value" value={encoded} />
        <Select
          id={id}
          label={field.field.label}
          value={selected}
          options={[
            { value: '', label: t('choose') },
            ...field.options.map((option) => ({ value: option.key, label: option.label })),
          ]}
          onChange={(next) => {
            setDraft(next);
          }}
        />
      </>
    );
  }

  // `multi` and `multi-long`. A fieldset of checkboxes, because the cap has to
  // be visible and enforced where somebody can see it — a listbox that silently
  // refuses the third tick is a control that appears broken.
  const chosen = new Set(Array.isArray(draft) ? (draft as string[]) : []);
  const atCap = field.maxSelections !== null && chosen.size >= field.maxSelections;

  return (
    <>
      <input type="hidden" name="value" value={encoded} />
      <fieldset className="flex flex-col gap-1.5">
        <legend className="type-caption text-foreground">
          {field.field.label}
          {field.maxSelections === null ? null : (
            <span className="text-foreground-subtle">
              {' '}
              {t('cap', { max: field.maxSelections })}
            </span>
          )}
        </legend>

        {field.options.map((option) => {
          const isChosen = chosen.has(option.key);
          return (
            <label
              key={option.key}
              className="flex items-center gap-2 type-body-sm text-foreground"
            >
              <input
                type="checkbox"
                checked={isChosen}
                disabled={!isChosen && atCap}
                onChange={() => {
                  const next = new Set(chosen);
                  if (isChosen) next.delete(option.key);
                  else next.add(option.key);
                  setDraft([...next]);
                }}
              />
              {option.label}
            </label>
          );
        })}
      </fieldset>
    </>
  );
}
