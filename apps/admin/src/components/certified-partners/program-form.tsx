'use client';

/**
 * The program builder (TASK-106f · `MON-3`): a new draft for one category, or
 * an edit of a program's fields. Every box is what `CertifiedProgramInputSchema`
 * / `CertifiedProgramUpdateSchema` read.
 *
 * - **Criteria** are one line each (`key | label`) while the program is a draft.
 *   Once it has opened they are frozen — audits cite them — so they are drawn
 *   read-only and sent back **as stored** in a hidden JSON field, which is what
 *   the full-replace `PUT` needs and what the service compares (the P105d rule).
 * - **Fair-price ranges** are one line each
 *   (`key | label | country | currency | low | high`), amounts in that line's
 *   own currency; a refusal names its line.
 *
 * Dispatched from `onSubmit` (P88e): a refusal keeps the boxes as typed.
 */

import { Button, Input, Select } from '@jeiger/ui';
import type { CertifiedProgram } from '@jeiger/contracts';

import {
  createProgramAction,
  updateProgramAction,
  type ProgramSaved,
} from '@/actions/certified-partners.actions';
import type { ActionResult } from '@/actions/action-result';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import { criteriaEditable, criteriaText, estimatesText } from '@/lib/certified-partner-consoles';

/** Every message on one path, joined — a line editor can be refused on several lines at once. */
function allErrorsOf(
  result: ActionResult<ProgramSaved> | undefined,
  path: string,
): string | undefined {
  if (result === undefined || result.ok) return undefined;
  const messages = result.fieldErrors.filter((error) => error.path === path).map((e) => e.message);
  return messages.length === 0 ? undefined : messages.join(' ');
}

export interface CategoryOption {
  readonly value: string;
  readonly label: string;
}

export function ProgramForm({
  program,
  categories,
  csrfField,
}: {
  /** Absent for a new draft. */
  readonly program?: CertifiedProgram;
  /** The categories a new draft may pick from, or `null` when they could not be read (an id box instead). */
  readonly categories?: readonly CategoryOption[] | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const creating = program === undefined;
  const { result, pending, formProps } = useKeptForm(
    creating ? createProgramAction : updateProgramAction,
  );
  const id = creating ? 'new-program' : `program-${program.id}`;
  const editable = creating || criteriaEditable(program.state);

  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={creating ? 'New program' : `Edit ${program.name}`}
    >
      {csrfField}
      {creating ? null : <input type="hidden" name="programId" value={program.id} />}

      <div className="grid gap-3 sm:grid-cols-2">
        {creating ? (
          categories === null || categories === undefined || categories.length === 0 ? (
            <Input
              id={`${id}-category`}
              name="categoryId"
              label="Category id"
              mono
              required
              hint={
                categories === null
                  ? 'The category list could not be read (it needs permission.taxonomy.read). Paste the category’s id.'
                  : 'Every active business category already has a program. Paste another category’s id.'
              }
              error={fieldErrorOf(result, 'categoryId')}
            />
          ) : (
            <Select
              id={`${id}-category`}
              name="categoryId"
              label="Category"
              defaultValue={categories[0]?.value}
              options={[...categories]}
              hint={selectError(
                fieldErrorOf(result, 'categoryId'),
                'One program per category; a member earns on leads in the category and every narrower one.',
              )}
            />
          )
        ) : null}
        <Input
          id={`${id}-name`}
          name="name"
          label="Name"
          required
          maxLength={120}
          defaultValue={program?.name}
          error={fieldErrorOf(result, 'name')}
        />
        <Input
          id={`${id}-badge`}
          name="badgeLabel"
          label="Badge label"
          required
          maxLength={40}
          defaultValue={program?.badgeLabel}
          hint="What a member’s listing shows beside the certified badge."
          error={fieldErrorOf(result, 'badgeLabel')}
        />
      </div>

      <TextareaField
        id={`${id}-description`}
        name="description"
        label="Description"
        rows={2}
        maxLength={2000}
        defaultValue={program?.description ?? undefined}
        error={fieldErrorOf(result, 'description')}
      />

      {editable ? (
        <TextareaField
          id={`${id}-criteria`}
          name="criteria"
          label="Criteria"
          rows={4}
          mono
          defaultValue={program === undefined ? undefined : criteriaText(program.criteria)}
          hint="One per line: key | what the auditor checks — e.g. licensed | Holds a current trade licence. 1 to 20, unique keys (lower-case letters, digits, underscores). Frozen once the program opens."
          error={allErrorsOf(result, 'criteria')}
        />
      ) : (
        <div className="grid gap-1.5">
          <span className="type-caption text-foreground-muted">
            Criteria — frozen since the program opened, because audits cite them
          </span>
          <ul className="list-disc pl-5 text-sm">
            {program.criteria.map((criterion) => (
              <li key={criterion.key}>
                <span className="font-mono">{criterion.key}</span> — {criterion.label}
              </li>
            ))}
          </ul>
          <input type="hidden" name="criteriaJson" value={JSON.stringify(program.criteria)} />
        </div>
      )}

      <TextareaField
        id={`${id}-estimates`}
        name="estimates"
        label="Fair-price ranges"
        rows={4}
        mono
        defaultValue={program === undefined ? undefined : estimatesText(program.estimates)}
        hint="One per line: key | job | country | currency | low | high — e.g. drain_clear | Clearing a blocked drain | CA | CAD | 80.00 | 150.00. What a consumer should expect to pay, never what a member must charge; one range per job and country."
        error={allErrorsOf(result, 'estimates')}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          {creating ? 'Create draft' : 'Save program'}
        </Button>
        <FormMessage state={result} success={creating ? undefined : 'Saved.'} />
      </div>
    </form>
  );
}
