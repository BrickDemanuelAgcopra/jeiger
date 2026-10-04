'use client';

/**
 * Bee's questionnaire editor (TASK-105d · `DATE-7`): write a draft, or edit
 * a question that is not retired. The boxes are `BeeQuestionInputSchema`'s:
 * a kind, the prompt per language, the options as one line each
 * (`key | English | Spanish`), whether it is required and its position.
 *
 * A **live** question has been answered, and an answer is a list of option
 * keys, so its kind is fixed and no option may be removed — the service
 * refuses both (`beeQuestionUpdateIssues`). The kind is drawn read-only then
 * and the hint says which lines must stay. Languages the editor has no box
 * for ride through an edit untouched in a hidden field.
 *
 * Dispatched from `onSubmit` (P88e): a refusal keeps the boxes as typed.
 */

import { useState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import { BEE_QUESTION_KINDS, type BeeQuestion, type BeeQuestionKind } from '@jeiger/contracts';

import { createBeeQuestionAction, updateBeeQuestionAction } from '@/actions/bee.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  BEE_EDITOR_LOCALES,
  BEE_KIND_LABELS,
  BEE_LOCALE_LABELS,
  extraLocalesOf,
  optionsText,
} from '@/lib/bee-consoles';

export function BeeQuestionForm({
  question,
  csrfField,
}: {
  /** Absent for a new draft. */
  readonly question?: BeeQuestion;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const creating = question === undefined;
  const { result, pending, formProps } = useKeptForm(
    creating ? createBeeQuestionAction : updateBeeQuestionAction,
  );
  const [kind, setKind] = useState<BeeQuestionKind>(question?.kind ?? 'single');
  const kindLocked = question?.state === 'live';
  const id = creating ? 'new-question' : `question-${question.key}`;
  const extras = question === undefined ? undefined : extraLocalesOf(question);
  const hasExtras =
    extras !== undefined &&
    (Object.keys(extras.prompt).length > 0 || Object.keys(extras.options).length > 0);

  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={creating ? 'New question' : `Edit ${question.key}`}
    >
      {csrfField}
      {creating ? null : <input type="hidden" name="key" value={question.key} />}
      {hasExtras ? (
        <input type="hidden" name="extraLocales" value={JSON.stringify(extras)} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        {creating ? (
          <Input
            id={`${id}-key`}
            name="key"
            label="Key"
            mono
            required
            maxLength={63}
            hint="Lower-case letters, digits and underscores. Permanent."
            error={fieldErrorOf(result, 'key')}
          />
        ) : null}
        {kindLocked ? (
          <p className="text-sm">
            Kind: {BEE_KIND_LABELS[kind]} (fixed — people have answered it)
            <input type="hidden" name="kind" value={kind} />
          </p>
        ) : (
          <Select
            id={`${id}-kind`}
            name="kind"
            label="Kind"
            value={kind}
            onChange={(value) => {
              const next = BEE_QUESTION_KINDS.find((entry) => entry === value);
              if (next !== undefined) setKind(next);
            }}
            options={BEE_QUESTION_KINDS.map((value) => ({
              value,
              label: BEE_KIND_LABELS[value],
            }))}
            hint={selectError(fieldErrorOf(result, 'kind'), undefined)}
          />
        )}
        <Input
          id={`${id}-position`}
          name="position"
          label="Position"
          type="number"
          min={0}
          max={500}
          step={1}
          mono
          required
          defaultValue={question?.position ?? 0}
          hint="Ascending; ties go by key."
          error={fieldErrorOf(result, 'position')}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {BEE_EDITOR_LOCALES.map((locale) => (
          <Input
            key={locale}
            id={`${id}-prompt-${locale}`}
            name={`prompt.${locale}`}
            label={`Question (${BEE_LOCALE_LABELS[locale]})`}
            maxLength={300}
            defaultValue={question?.prompt[locale]}
            hint={
              locale === 'en' ? 'At least one language.' : 'Optional; English is shown otherwise.'
            }
            error={
              fieldErrorOf(result, `prompt.${locale}`) ??
              (locale === 'en' ? fieldErrorOf(result, 'prompt') : undefined)
            }
          />
        ))}
      </div>

      {kind === 'scale' ? (
        <p className="text-sm text-foreground-muted">
          A scale is answered 1–5 and has no options.
          <input type="hidden" name="options" value="" />
        </p>
      ) : (
        <TextareaField
          id={`${id}-options`}
          name="options"
          label="Options"
          rows={6}
          mono
          defaultValue={question === undefined ? '' : optionsText(question.options)}
          hint={
            kindLocked
              ? 'One per line: key | English | Spanish. People have picked these, so every key must stay — relabel, reorder or add.'
              : 'One per line: key | English | Spanish. Two to twelve options; the key is permanent once published.'
          }
          error={fieldErrorOf(result, 'options')}
        />
      )}

      <Checkbox
        id={`${id}-required`}
        name="required"
        label="Required"
        description="The questionnaire is complete only once this is answered."
        defaultChecked={question?.required ?? true}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending}>
          {creating ? 'Save draft' : 'Save changes'}
        </Button>
        <FormMessage state={result} success="Saved." />
      </div>
    </form>
  );
}
