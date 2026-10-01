/**
 * An event's registration form, answered on the phone (`RSVP-1`, `NET-1`;
 * P100j · TASK-100j; feature map §27 row 3; ADR-139).
 *
 * The web's twin (`apps/web/src/components/events/registration-questions.tsx`)
 * over the same contracts: `visibleFieldIds` decides what is asked as the
 * answers change, `restrictedQuestionIds` (the sensitive questions this
 * person's region does not let the event ask them) are never drawn, and the
 * screen sends `registrationAnswersOf` — so a value typed into a question a
 * condition then hid stays in the draft and is not sent. A refusal names its
 * question (`answerRefusalOf`) and is shown beside it, in the web's words.
 *
 * Controlled throughout: the screen owns the draft, because Going, Maybe and a
 * waitlist claim all send it.
 */

import { Text, View } from 'react-native';
import { Checkbox, Input, Radio, Select, useTheme } from '@jeiger/ui-native';
import {
  draftValues,
  isTickField,
  LEGACY_YES_NO_OPTIONS,
  visibleFieldIds,
  type AnswerDraft,
  type FormAnswerValue,
  type FormField,
} from '@jeiger/contracts';

import { ANSWER_PROBLEM_COPY, optionLabel, type AnswerProblem } from '@/lib/registration-copy';

export function RegistrationQuestions({
  fields,
  restrictedQuestionIds,
  draft,
  problem,
  onChange,
}: {
  readonly fields: readonly FormField[];
  readonly restrictedQuestionIds: readonly string[];
  readonly draft: AnswerDraft;
  readonly problem: AnswerProblem | null;
  readonly onChange: (fieldId: string, value: FormAnswerValue) => void;
}): React.JSX.Element | null {
  const theme = useTheme();
  const visible = visibleFieldIds(
    fields,
    draftValues(fields, draft),
    new Set(restrictedQuestionIds),
  );
  const asked = fields.filter((field) => visible.has(field.id));
  if (asked.length === 0) return null;

  return (
    <View style={{ gap: theme.space[3] }} testID="registration-questions">
      <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
        A few questions from the organizer
      </Text>
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
        Your answers go to the organizer with your RSVP.
      </Text>
      {asked.map((field) => (
        <Question
          key={field.id}
          field={field}
          value={draft[field.id]}
          error={problem?.fieldId === field.id ? ANSWER_PROBLEM_COPY[problem.code] : undefined}
          onChange={(value) => {
            onChange(field.id, value);
          }}
        />
      ))}
    </View>
  );
}

function Question({
  field,
  value,
  error,
  onChange,
}: {
  readonly field: FormField;
  readonly value: FormAnswerValue | undefined;
  readonly error: string | undefined;
  readonly onChange: (value: FormAnswerValue) => void;
}): React.JSX.Element {
  const theme = useTheme();
  const label = field.required ? `${field.label} (required)` : field.label;
  const testID = `answer-${field.id}`;
  const text = typeof value === 'string' ? value : '';
  const errorLine =
    error === undefined ? null : (
      <Text
        style={{ ...theme.type.caption, color: theme.colors.danger }}
        accessibilityRole="alert"
        testID={`${testID}-error`}
      >
        {error}
      </Text>
    );

  if (isTickField(field.type)) {
    return (
      <View style={{ gap: theme.space[1] }}>
        <Checkbox label={label} checked={value === true} onChange={onChange} testID={testID} />
        {errorLine}
      </View>
    );
  }

  const options = field.options ?? [];
  if (field.type === 'radio') {
    const legacyYesNo =
      options.length === 2 &&
      options.every((option, index) => option === LEGACY_YES_NO_OPTIONS[index]);
    return (
      <View style={{ gap: theme.space[1] }}>
        <Radio
          label={label}
          value={text}
          onChange={onChange}
          options={options.map((option) => ({
            value: option,
            label: optionLabel(option, legacyYesNo),
          }))}
          testID={testID}
        />
        {errorLine}
      </View>
    );
  }

  if (field.type === 'multi_select') {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <View style={{ gap: theme.space[1] }} testID={testID}>
        <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>{label}</Text>
        {field.maxSelections === undefined ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {`Choose up to ${String(field.maxSelections)}.`}
          </Text>
        )}
        {options.map((option) => (
          <Checkbox
            key={option}
            label={option}
            checked={chosen.includes(option)}
            onChange={(checked) => {
              onChange(
                checked
                  ? options.filter((each) => each === option || chosen.includes(each))
                  : chosen.filter((each) => each !== option),
              );
            }}
            testID={`${testID}-${option}`}
          />
        ))}
        {errorLine}
      </View>
    );
  }

  if (field.type === 'dropdown') {
    return (
      <View style={{ gap: theme.space[1] }}>
        <Select
          label={label}
          value={text === '' ? undefined : text}
          placeholder="Choose…"
          onChange={onChange}
          options={options.map((option) => ({ value: option, label: option }))}
          testID={testID}
        />
        {errorLine}
      </View>
    );
  }

  return (
    <Input
      label={label}
      value={text}
      onChangeText={onChange}
      error={error}
      multiline={field.type === 'textarea'}
      keyboardType={
        field.type === 'email'
          ? 'email-address'
          : field.type === 'phone'
            ? 'phone-pad'
            : field.type === 'number'
              ? field.integer === true
                ? 'number-pad'
                : 'decimal-pad'
              : 'default'
      }
      autoCapitalize={field.type === 'email' ? 'none' : 'sentences'}
      autoComplete={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'off'}
      placeholder={field.type === 'date' ? 'YYYY-MM-DD' : undefined}
      hint={field.type === 'date' ? 'Year, month and day, as 2026-10-31.' : undefined}
      testID={testID}
    />
  );
}
