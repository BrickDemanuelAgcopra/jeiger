/**
 * One questionnaire question, drawn by its type (TASK-094f · `SVC-1`, feature
 * map §21 row 1 "dynamic form"; the web's `project-form.tsx` `Question`).
 *
 * The question is what `GET /services/questionnaire` answered for the chosen
 * category — never a contracts default. The field holds what a control would
 * hold on the web (`readonly string[]`: one value for most, several for a
 * multi-choice, `'yes'`/`'no'` for a yes/no), and `serviceProjectWriteOf`
 * turns it into an answer the same way on both surfaces. The field never
 * judges an answer: an error is the API's, for this question
 * (`answers.<key>`), drawn under it.
 *
 * A choice is a row of chips rather than the design system's `Radio` cards:
 * each option is one tap, its selected state is exposed, and each carries a
 * `testID` Detox can reach.
 */

import { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import RNDateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import type { ServiceQuestion } from '@jeiger/contracts';
import { Input, useTheme } from '@jeiger/ui-native';

import { Chip } from '@/components/restaurant/parts';
import { calendarDateLabel } from '@/lib/services-copy';

export function QuestionField({
  question,
  values,
  onChange,
  error,
}: {
  readonly question: ServiceQuestion;
  readonly values: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly error: string | undefined;
}): React.JSX.Element {
  const theme = useTheme();
  const label = question.required ? `${question.label} (required)` : question.label;
  const testID = `question-${question.key}`;
  const note = error === undefined ? (question.help ?? null) : error;

  if (question.type === 'text' || question.type === 'number') {
    return (
      <Input
        label={label}
        value={values[0] ?? ''}
        onChangeText={(text) => onChange([text])}
        {...(question.type === 'number' ? { keyboardType: 'decimal-pad' as const } : {})}
        {...(question.type === 'text' && question.maxLength !== null
          ? { maxLength: question.maxLength }
          : {})}
        {...(question.help === null ? {} : { hint: question.help })}
        {...(error === undefined ? {} : { error })}
        testID={testID}
      />
    );
  }

  const options =
    question.type === 'yes_no'
      ? [
          { key: 'yes', label: 'Yes' },
          { key: 'no', label: 'No' },
        ]
      : question.type === 'date'
        ? []
        : (question.options ?? []);
  const multi = question.type === 'multi_choice';

  return (
    <View style={{ gap: theme.space[1] }} testID={testID}>
      <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>{label}</Text>
      {question.type === 'date' ? (
        <DateOnlyField
          label={question.label}
          value={values[0] ?? null}
          onChange={(date) => onChange(date === null ? [] : [date])}
          testID={`${testID}-date`}
        />
      ) : (
        <View
          accessibilityRole={multi ? undefined : 'radiogroup'}
          accessibilityLabel={question.label}
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
        >
          {options.map((option) => {
            const selected = values.includes(option.key);
            return (
              <Chip
                key={option.key}
                label={option.label}
                selected={selected}
                onPress={() =>
                  onChange(
                    multi
                      ? selected
                        ? values.filter((value) => value !== option.key)
                        : [...values, option.key]
                      : selected
                        ? []
                        : [option.key],
                  )
                }
                testID={`${testID}-${option.key}`}
              />
            );
          })}
        </View>
      )}
      {note === null ? null : (
        <Text
          accessibilityLiveRegion={error === undefined ? 'none' : 'polite'}
          style={{
            ...theme.type.caption,
            color: error === undefined ? theme.colors.foregroundMuted : theme.colors.danger,
          }}
          testID={error === undefined ? undefined : `answer-error-${question.key}`}
        >
          {note}
        </Text>
      )}
    </View>
  );
}

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * A calendar date, picked natively. The picker chooses **numbers, not an
 * instant** (P56): it is seeded with a local-constructed `Date` and read back
 * with the local getters, so the device's zone cancels and a `YYYY-MM-DD`
 * comes out that no zone has moved.
 */
export function DateOnlyField({
  label,
  value,
  onChange,
  testID,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly onChange: (next: string | null) => void;
  readonly testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const seed = (): Date => {
    if (value === null) return new Date();
    const [year = 2000, month = 1, day = 1] = value.split('-').map(Number);
    return new Date(year, month - 1, day, 12, 0, 0, 0);
  };
  const commit = (event: DateTimePickerEvent, picked: Date | undefined): void => {
    setOpen(false);
    if (event.type !== 'set' || picked === undefined) return;
    onChange(`${picked.getFullYear()}-${pad(picked.getMonth() + 1)}-${pad(picked.getDate())}`);
  };
  const show = (): void => {
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({ value: seed(), mode: 'date', onChange: commit });
    } else {
      setOpen((current) => !current);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }}>
      <View style={{ flexDirection: 'row', gap: theme.space[2], alignItems: 'center' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${value === null ? 'not chosen' : calendarDateLabel(value)}`}
          onPress={show}
          style={{
            minHeight: theme.control.md,
            justifyContent: 'center',
            paddingHorizontal: theme.space[3],
            borderRadius: theme.radius.button,
            borderWidth: 1,
            borderColor: theme.colors.border,
          }}
          testID={testID}
        >
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {value === null ? 'Choose a date' : calendarDateLabel(value)}
          </Text>
        </Pressable>
        {value === null ? null : (
          <Chip label="Clear" onPress={() => onChange(null)} testID={`${testID}-clear`} />
        )}
      </View>
      {open && Platform.OS !== 'android' ? (
        <RNDateTimePicker value={seed()} mode="date" display="inline" onChange={commit} />
      ) : null}
    </View>
  );
}
