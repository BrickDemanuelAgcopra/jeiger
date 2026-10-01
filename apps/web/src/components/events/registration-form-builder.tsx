'use client';

/**
 * The registration form builder (`NET-1`, `RSVP-1`; P100j · TASK-100j;
 * feature map §27 row 3 "registration form builder (text/textarea/number/
 * email/phone/dropdown/radio/checkbox/multi/date/required/conditional/
 * consent)"; ADR-139), on an event's RSVPs section.
 *
 * ## Drawn from the rules the save will apply
 *
 * `GET …/rsvp-settings/form-rules` says what this organizer's form is held to:
 * the `registration_form_builder` flag, the enabled types, the count, the
 * label length and the sensitive categories with their region folded in. The
 * kinds offered are `builderFieldKinds` of that — with the flag off, **P48's
 * four and nothing else**, and no condition or sensitive control — and every
 * problem is `validateRegistrationForm` of it, shown beside its question
 * before the save is offered. The save is still the judge: a rule that
 * changed in between comes back as `details.problems` and lands in the same
 * place.
 *
 * ## `registration.forms`
 *
 * One optional, unconditional text question is the basic RSVP question; more
 * is a registration form, sold as `registration.forms` (q263). The page asks
 * the gate, and a form that would need it is not offered for saving without
 * it: a plan the organizer can buy gets the upgrade sentence, anything else
 * (a flag, a region) a plain one.
 *
 * ## Survives its own refusal
 *
 * Every box is controlled and the submit is dispatched from `onSubmit` in a
 * transition, so a refused save does not reset the selects (TASK-088e). A
 * saved form starts the drafts again from **the save's own answer** — what was
 * stored — and refreshes the page, which is what hands the limits form above
 * the new questions to carry (it sends them back on every limits save, so a
 * stale copy there would delete this form). The component is not keyed on the
 * saved questions: a remount would drop the "saved" sentence the moment the
 * refresh landed, and edits in progress when the limits are saved.
 */

import { startTransition, useActionState, useEffect, useId, useMemo, useState } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  builderFieldKinds,
  isChoiceField,
  isRegistrationForm,
  PLANS_PATH,
  storedTypeOf,
  type BuilderFieldKind,
  type FormField,
  type GateOutcome,
  type RegistrationFormRulesView,
} from '@jeiger/contracts';

import { saveRegistrationForm } from '@/actions/attendance.actions';
import { EventFields, TEXTAREA_CLASS } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import {
  builderProblems,
  conditionTargets,
  conditionValues,
  draftOf,
  edited,
  fieldOf,
  moved,
  newDraft,
  refusedProblems,
  type BuilderProblem,
  type DraftField,
} from '@/lib/registration-form-builder';

export function RegistrationFormBuilder({
  csrf,
  eventId,
  rules,
  saved,
  forms,
  answersHref,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly rules: RegistrationFormRulesView;
  /** The questions as stored. */
  readonly saved: readonly FormField[];
  /** `registration.forms` for this organizer. */
  readonly forms: GateOutcome;
  /** The answers file, where this organizer's role may download it. */
  readonly answersHref: string | null;
}): React.JSX.Element {
  const t = useTranslations('events.registrationBuilder');
  const router = useRouter();
  const [drafts, setDrafts] = useState<readonly DraftField[]>(() =>
    saved.map((field) => draftOf(field, rules.builder)),
  );
  const kinds = builderFieldKinds(rules);
  const [adding, setAdding] = useState<BuilderFieldKind>(kinds[0] ?? 'text');
  const [result, dispatch, pending] = useActionState(saveRegistrationForm, undefined);
  // A refused save's problems describe the questions as sent; any edit after it makes them stale.
  const [editedSinceSave, setEdited] = useState(false);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  // A save's answer is what was stored: the drafts start again from it, once
  // per answer (state adjusted while rendering, React's derived-state pattern).
  const [settled, setSettled] = useState(result);
  if (result !== settled) {
    setSettled(result);
    if (result?.ok === true) {
      setDrafts(result.data.questions.map((field) => draftOf(field, rules.builder)));
    }
  }

  const fields = useMemo(() => drafts.map(fieldOf), [drafts]);
  const problems = useMemo(() => builderProblems(drafts, rules, saved), [drafts, rules, saved]);
  const refused =
    result === undefined || result.ok || editedSinceSave
      ? new Map<string, BuilderProblem[]>()
      : refusedProblems(result.fieldErrors);
  const needsForms = isRegistrationForm(fields) && forms !== 'allow';
  const blocked = problems.size > 0 || needsForms;
  const full = drafts.length >= rules.maxFields;

  const change = (next: (current: readonly DraftField[]) => readonly DraftField[]): void => {
    setEdited(true);
    setDrafts(next);
  };
  const update = (index: number, patch: Partial<DraftField>): void => {
    change((current) => current.map((draft, at) => (at === index ? edited(draft, patch) : draft)));
  };

  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setEdited(false);
    startTransition(() => {
      dispatch(data);
    });
  };

  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      className="flex flex-col gap-4"
      data-testid="registration-builder"
    >
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="questions" value={JSON.stringify(fields)} />

      <p className="text-xs text-foreground-muted">
        {rules.builder ? t('intro') : t('builderOff')}
      </p>

      {drafts.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="builder-empty">
          {t('empty')}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {drafts.map((draft, index) => (
            <li key={draft.id}>
              <QuestionEditor
                draft={draft}
                index={index}
                count={drafts.length}
                drafts={drafts}
                rules={rules}
                kinds={kinds}
                problems={[...(problems.get(draft.id) ?? []), ...(refused.get(draft.id) ?? [])]}
                onChange={(patch) => {
                  update(index, patch);
                }}
                onMove={(by) => {
                  change((current) => moved(current, index, by));
                }}
                onRemove={() => {
                  change((current) => current.filter((_, at) => at !== index));
                }}
              />
            </li>
          ))}
        </ol>
      )}

      <Problems
        id="builder-form-problems"
        problems={[...(problems.get('') ?? []), ...(refused.get('') ?? [])]}
      />

      <div className="flex flex-wrap items-end gap-2">
        <Select
          label={t('addKind')}
          value={adding}
          onChange={(value) => {
            setAdding(value as BuilderFieldKind);
          }}
          options={kinds.map((kind) => ({ value: kind, label: t(`kinds.${kind}`) }))}
          containerClassName="max-w-56"
          disabled={full}
          data-testid="builder-add-kind"
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={full || kinds.length === 0}
          onClick={() => {
            change((current) => [...current, newDraft(adding, current)]);
          }}
          data-testid="builder-add"
        >
          {t('add')}
        </Button>
      </div>
      <p className="text-xs text-foreground-muted" data-testid="builder-count">
        {full
          ? t('full', { max: rules.maxFields })
          : t('count', { n: drafts.length, max: rules.maxFields })}
      </p>

      {needsForms ? (
        <p className="text-sm text-foreground-muted" data-testid="builder-needs-forms">
          {forms === 'upgrade' ? t('formsUpgrade') : t('formsUnavailable')}{' '}
          {forms === 'upgrade' ? (
            <Link
              href={PLANS_PATH as Route}
              className="text-foreground underline underline-offset-2"
              data-testid="builder-upgrade-link"
            >
              {t('plansLink')}
            </Link>
          ) : null}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          size="sm"
          loading={pending}
          disabled={blocked}
          data-testid="builder-save"
        >
          {t('save')}
        </Button>
        {result?.ok === true ? (
          <output className="text-sm text-success" data-testid="builder-saved">
            {t('saved')}
          </output>
        ) : null}
        {answersHref === null ? null : (
          <a
            href={answersHref}
            download
            className="text-sm text-foreground underline underline-offset-2"
            data-testid="builder-answers-export"
          >
            {t('exportAnswers')}
          </a>
        )}
      </div>
      {result !== undefined && !result.ok && refused.size === 0 ? (
        <FormError result={result} />
      ) : null}
    </form>
  );
}

function Problems({
  id,
  problems,
}: {
  readonly id: string;
  readonly problems: readonly BuilderProblem[];
}): React.JSX.Element | null {
  const t = useTranslations('events.registrationBuilder.problems');
  if (problems.length === 0) return null;
  return (
    <ul
      id={id}
      className="flex flex-col gap-0.5 text-xs text-danger"
      data-testid="builder-problems"
    >
      {problems.map((problem) => (
        <li key={`${problem.code}:${problem.message}`}>
          {t.has(problem.code) ? t(problem.code) : problem.message}
        </li>
      ))}
    </ul>
  );
}

function QuestionEditor({
  draft,
  index,
  count,
  drafts,
  rules,
  kinds,
  problems,
  onChange,
  onMove,
  onRemove,
}: {
  readonly draft: DraftField;
  readonly index: number;
  readonly count: number;
  readonly drafts: readonly DraftField[];
  readonly rules: RegistrationFormRulesView;
  readonly kinds: readonly BuilderFieldKind[];
  readonly problems: readonly BuilderProblem[];
  readonly onChange: (change: Partial<DraftField>) => void;
  readonly onMove: (by: -1 | 1) => void;
  readonly onRemove: () => void;
}): React.JSX.Element {
  const t = useTranslations('events.registrationBuilder');
  const id = useId();
  const problemsId = `${id}-problems`;
  const name = draft.label.trim() === '' ? t('untitled', { n: index + 1 }) : draft.label.trim();
  const type = storedTypeOf(draft.kind);
  const targets = conditionTargets(drafts, index);
  const watched = drafts.find((other) => other.id === draft.showWhenFieldId);
  const values = conditionValues(watched);
  // A kind no longer offered stays drawn for a question saved with it.
  const kindOptions = kinds.includes(draft.kind) ? kinds : [draft.kind, ...kinds];

  const controls = (
    <div className="flex flex-wrap gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={index === 0}
        onClick={() => {
          onMove(-1);
        }}
        aria-label={t('moveUp', { name })}
      >
        {t('up')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={index === count - 1}
        onClick={() => {
          onMove(1);
        }}
        aria-label={t('moveDown', { name })}
      >
        {t('down')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onRemove}
        aria-label={t('remove', { name })}
        data-testid={`builder-remove-${draft.id}`}
      >
        {t('removeShort')}
      </Button>
    </div>
  );

  return (
    <fieldset
      className="flex flex-col gap-3 rounded-md border border-border p-4"
      aria-describedby={problems.length === 0 ? undefined : problemsId}
      data-testid={`builder-question-${draft.id}`}
    >
      <legend className="type-label px-1">{t('legend', { n: index + 1 })}</legend>

      {draft.locked ? (
        <>
          <p className="text-sm">{draft.label}</p>
          <p className="text-xs text-foreground-muted" data-testid="builder-locked">
            {t('locked')}
          </p>
        </>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
            <Select
              label={t('kind')}
              value={draft.kind}
              onChange={(value) => {
                onChange({ kind: value as BuilderFieldKind });
              }}
              options={kindOptions.map((kind) => ({ value: kind, label: t(`kinds.${kind}`) }))}
              data-testid="builder-kind"
            />
            {draft.kind === 'consent' ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-label`} className="type-caption text-foreground-muted">
                  {t('statement')}
                </label>
                <textarea
                  id={`${id}-label`}
                  className={TEXTAREA_CLASS}
                  rows={2}
                  maxLength={rules.labelMaxLength}
                  value={draft.label}
                  onChange={(event) => {
                    onChange({ label: event.target.value });
                  }}
                  data-testid="builder-label"
                />
              </div>
            ) : (
              <Input
                id={`${id}-label`}
                label={t('label')}
                value={draft.label}
                maxLength={rules.labelMaxLength}
                onChange={(event) => {
                  onChange({ label: event.target.value });
                }}
                data-testid="builder-label"
              />
            )}
          </div>

          <Checkbox
            label={draft.kind === 'consent' ? t('mustTick') : t('required')}
            checked={draft.required}
            onCheckedChange={(checked) => {
              onChange({ required: checked === true });
            }}
            data-testid="builder-required"
          />

          {isChoiceField(type) && draft.kind !== 'yes_no' ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-options`} className="type-caption text-foreground-muted">
                {t('options')}
              </label>
              <textarea
                id={`${id}-options`}
                className={TEXTAREA_CLASS}
                rows={3}
                value={draft.options}
                aria-describedby={`${id}-options-hint`}
                onChange={(event) => {
                  onChange({ options: event.target.value });
                }}
                data-testid="builder-options"
              />
              <p id={`${id}-options-hint`} className="text-xs text-foreground-muted">
                {t('optionsHint')}
              </p>
            </div>
          ) : null}

          {type === 'number' ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                label={t('min')}
                inputMode="decimal"
                value={draft.min}
                onChange={(event) => {
                  onChange({ min: event.target.value });
                }}
                data-testid="builder-min"
              />
              <Input
                label={t('max')}
                inputMode="decimal"
                value={draft.max}
                onChange={(event) => {
                  onChange({ max: event.target.value });
                }}
                data-testid="builder-max"
              />
              <Checkbox
                label={t('integer')}
                checked={draft.integer}
                onCheckedChange={(checked) => {
                  onChange({ integer: checked === true });
                }}
                containerClassName="self-end"
              />
            </div>
          ) : null}

          {type === 'multi_select' ? (
            <Input
              label={t('maxSelections')}
              hint={t('maxSelectionsHint')}
              inputMode="numeric"
              value={draft.maxSelections}
              onChange={(event) => {
                onChange({ maxSelections: event.target.value });
              }}
              containerClassName="max-w-56"
              data-testid="builder-max-selections"
            />
          ) : null}

          {/* Conditions and sensitive declarations are the builder's: P48 had neither. */}
          {rules.builder ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label={t('showWhen')}
                value={draft.showWhenFieldId}
                onChange={(value) => {
                  onChange({ showWhenFieldId: value, showWhenEquals: '' });
                }}
                options={[
                  { value: '', label: t('always') },
                  ...targets.map((target) => ({
                    value: target.id,
                    label: t('after', { name: target.label.trim() }),
                  })),
                  // A condition on a question that has since moved below stays drawn, to be fixed.
                  ...(draft.showWhenFieldId !== '' &&
                  !targets.some((target) => target.id === draft.showWhenFieldId)
                    ? [{ value: draft.showWhenFieldId, label: t('laterQuestion') }]
                    : []),
                ]}
                disabled={index === 0 && draft.showWhenFieldId === ''}
                data-testid="builder-show-when"
              />
              {draft.showWhenFieldId !== '' && values.length > 0 ? (
                <Select
                  label={t('showWhenEquals')}
                  value={draft.showWhenEquals}
                  onChange={(value) => {
                    onChange({ showWhenEquals: value });
                  }}
                  options={[
                    { value: '', label: t('anyAnswer') },
                    ...values.map((value) => ({ value, label: value })),
                  ]}
                  data-testid="builder-show-when-equals"
                />
              ) : null}
              {draft.kind === 'consent' ? null : (
                <Select
                  label={t('sensitive')}
                  hint={t('sensitiveHint')}
                  value={draft.sensitive}
                  onChange={(value) => {
                    onChange({ sensitive: value });
                  }}
                  options={[
                    { value: '', label: t('notSensitive') },
                    ...rules.sensitive.map((rule) => ({
                      value: rule.key,
                      label: rule.allowed
                        ? t.has(`categories.${rule.key}`)
                          ? t(`categories.${rule.key}`)
                          : rule.key.replace(/_/gu, ' ')
                        : t('categoryRefused', {
                            name: t.has(`categories.${rule.key}`)
                              ? t(`categories.${rule.key}`)
                              : rule.key.replace(/_/gu, ' '),
                          }),
                      disabled: !rule.allowed && draft.sensitive !== rule.key,
                    })),
                  ]}
                  data-testid="builder-sensitive"
                />
              )}
            </div>
          ) : null}
        </>
      )}

      {controls}
      <Problems id={problemsId} problems={problems} />
    </fieldset>
  );
}
