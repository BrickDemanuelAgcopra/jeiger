/**
 * A venue type's event fields, drawn from data (TASK-240, `EVT-21`, PRD §12
 * q1347).
 *
 * The fields are an administrator's (`VenueType.eventFields`), so nothing here
 * names one: each `VenueFieldDef` picks its control by `type` — a number box, a
 * radio list, toggle chips, Yes / No chips or a text box — and states what the
 * definition states (required, help, range and unit, length). The same
 * definitions are checked by `venueDetailsProblems` on the phone before a save
 * and by the API after it, and a problem is drawn beside its control.
 *
 * Controlled throughout: the section owns the draft and the save.
 */

import { Text, View } from 'react-native';
import { Input, Radio, Tag, useTheme } from '@jeiger/ui-native';
import type { VenueDetailValue, VenueFieldDef } from '@jeiger/contracts';

import {
  fieldLabel,
  numberAnswerOf,
  numberHint,
  type VenueDetailsDraft,
} from '@/lib/venue-details';

/** The radio value that stands for "no answer" on an optional choice. */
const UNSET = '';

export function VenueDetailFields({
  fields,
  details,
  errors,
  onChange,
  disabled = false,
  testID = 'venue-detail',
}: {
  readonly fields: readonly VenueFieldDef[];
  readonly details: VenueDetailsDraft;
  /** Messages keyed by field key (`players_per_side`). */
  readonly errors: Readonly<Record<string, string>>;
  readonly onChange: (key: string, value: VenueDetailValue | undefined) => void;
  readonly disabled?: boolean;
  readonly testID?: string;
}): React.JSX.Element | null {
  const theme = useTheme();
  if (fields.length === 0) return null;
  return (
    <View style={{ gap: theme.space[4] }} testID={`${testID}-fields`}>
      {fields.map((field) => (
        <VenueDetailField
          key={field.key}
          field={field}
          value={details[field.key]}
          error={errors[field.key]}
          disabled={disabled}
          onChange={(value) => onChange(field.key, value)}
          testID={`${testID}-${field.key}`}
        />
      ))}
    </View>
  );
}

function VenueDetailField({
  field,
  value,
  error,
  disabled,
  onChange,
  testID,
}: {
  readonly field: VenueFieldDef;
  readonly value: VenueDetailValue | undefined;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: VenueDetailValue | undefined) => void;
  readonly testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const label = fieldLabel(field);

  const help =
    field.help === undefined ? null : (
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
        {field.help}
      </Text>
    );
  const errorLine =
    error === undefined ? null : (
      <Text
        accessibilityRole="alert"
        style={{ ...theme.type.caption, color: theme.colors.danger }}
        testID={`${testID}-error`}
      >
        {error}
      </Text>
    );
  const heading = (
    <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>{label}</Text>
  );

  switch (field.type) {
    case 'number':
      return (
        <Input
          label={label}
          value={value === undefined ? '' : String(value)}
          onChangeText={(text) => onChange(numberAnswerOf(text))}
          keyboardType="number-pad"
          mono
          editable={!disabled}
          hint={
            field.help === undefined ? numberHint(field) : `${field.help} · ${numberHint(field)}`
          }
          error={error}
          testID={testID}
        />
      );

    case 'text':
      return (
        <Input
          label={label}
          value={typeof value === 'string' ? value : ''}
          onChangeText={(text) => onChange(text.length === 0 ? undefined : text)}
          maxLength={field.maxLength}
          editable={!disabled}
          hint={field.help}
          error={error}
          testID={testID}
        />
      );

    case 'single_select': {
      const options = (field.options ?? []).map((option) => ({
        value: option.key,
        label: option.label,
        disabled,
      }));
      return (
        <View style={{ gap: theme.space[1] }}>
          {/* `Radio` names its group for a screen reader but draws no label. */}
          {heading}
          {help}
          <Radio
            label={label}
            value={typeof value === 'string' ? value : field.required ? undefined : UNSET}
            onChange={(next) => onChange(next === UNSET ? undefined : next)}
            options={
              field.required
                ? options
                : [...options, { value: UNSET, label: 'No preference', disabled }]
            }
            testID={testID}
          />
          {errorLine}
        </View>
      );
    }

    case 'multi_select': {
      const chosen = Array.isArray(value) ? value : [];
      const options = field.options ?? [];
      return (
        <View style={{ gap: theme.space[2] }} testID={testID}>
          {heading}
          {help}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            {options.map((option) => (
              <Tag
                key={option.key}
                size="sm"
                selected={chosen.includes(option.key)}
                onToggle={(on) => {
                  if (disabled) return;
                  // In the definition's order, so a stored list reads as the console wrote it.
                  onChange(
                    on
                      ? options
                          .map((each) => each.key)
                          .filter((key) => key === option.key || chosen.includes(key))
                      : chosen.filter((key) => key !== option.key),
                  );
                }}
                accessibilityLabel={`${field.label}: ${option.label}`}
                testID={`${testID}-${option.key}`}
              >
                {option.label}
              </Tag>
            ))}
          </View>
          {errorLine}
        </View>
      );
    }

    case 'boolean':
      return (
        <View style={{ gap: theme.space[2] }} accessibilityLabel={label} testID={testID}>
          {heading}
          {help}
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            {(
              [
                [true, 'Yes', 'yes'],
                [false, 'No', 'no'],
              ] as const
            ).map(([answer, word, id]) => (
              <Tag
                key={id}
                size="sm"
                selected={value === answer}
                onToggle={(on) => {
                  if (disabled) return;
                  // Pressing the chosen answer again takes the answer back.
                  onChange(on ? answer : undefined);
                }}
                accessibilityLabel={`${field.label}: ${word}`}
                testID={`${testID}-${id}`}
              >
                {word}
              </Tag>
            ))}
          </View>
          {errorLine}
        </View>
      );
  }
}
