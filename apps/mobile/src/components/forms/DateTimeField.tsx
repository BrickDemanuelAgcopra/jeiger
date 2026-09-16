/**
 * A date and a start time, picked natively, **in the event's own zone**
 * (P56 · `EVT-3`).
 *
 * ## Why the picker is never told about the zone
 *
 * `@react-native-community/datetimepicker` takes a `Date` and hands one back,
 * and a `Date` is an instant. It also has a `timeZoneName` prop — and using it
 * would mean the wall clock a person sees depends on a native implementation
 * that differs between iOS and Android and between Android versions.
 *
 * So the zone is handled here, in JavaScript, and the picker is used as what it
 * is: a way of choosing six numbers. The value handed to it is a `Date`
 * constructed with the **local** constructor from the event's wall clock, so the
 * dial reads "3 October, 19:00" whatever zone the phone is in; the value read
 * back is taken with the **local** getters, giving those six numbers again; and
 * `zonedLocalToIso` in `@jeiger/contracts` turns them into the instant the event
 * means. The phone's own zone cancels out, and the same arithmetic runs here as
 * runs in `apps/web`'s form.
 *
 * The one place it does not cancel exactly is an hour that does not exist in the
 * *device's* zone (the hour skipped in spring), where `new Date(y, m, d, h, …)`
 * shifts forward. The reader takes whatever the picker then shows, so the field
 * agrees with itself, and `zonedLocalToIso` resolves the event's own gap the
 * same way a clock does.
 *
 * ## Two platforms, two shapes, one field
 *
 * Android's picker is a **dialog** opened imperatively, and date and time are
 * two of them — so choosing a start is date-then-time, which is what an Android
 * user expects. iOS's is a **view**, so it is rendered under the row it belongs
 * to. Both go through the same `commit`, so there is one conversion.
 */

import { useCallback, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import RNDateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import { isoToZonedLocal, type LocalDateTime } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

export interface DateTimeFieldProps {
  readonly label: string;
  /** The current wall clock, or `null` when the event has no start yet. */
  readonly value: LocalDateTime | null;
  /** The event's IANA zone — what the numbers mean. */
  readonly zone: string;
  readonly onChange: (next: LocalDateTime) => void;
  readonly error?: string | undefined;
  readonly testID?: string;
}

/** Which half of the start a picker is currently showing. */
type Open = 'none' | 'date' | 'time';

const pad = (value: number): string => String(value).padStart(2, '0');

/** The wall clock as a `Date` in the *device's* zone, so a picker shows those numbers. */
function toPickerDate(value: LocalDateTime | null): Date {
  if (value === null) {
    // A start nobody has chosen opens on the next whole hour, which is a more
    // useful default than "now" for something being scheduled.
    const next = new Date();
    next.setMinutes(0, 0, 0);
    next.setHours(next.getHours() + 1);
    return next;
  }
  const [year = 0, month = 1, day = 1] = value.date.split('-').map(Number);
  const [hour = 0, minute = 0] = value.time.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/** The six numbers back off a picker's answer, read with the local getters. */
function fromPickerDate(picked: Date): LocalDateTime {
  return {
    date: `${picked.getFullYear()}-${pad(picked.getMonth() + 1)}-${pad(picked.getDate())}`,
    time: `${pad(picked.getHours())}:${pad(picked.getMinutes())}`,
  };
}

/**
 * Android's dialogs, chained: date, then time.
 *
 * A module-level function rather than a `useCallback`, because it calls itself
 * — choosing a day and being left without a start is a half-finished answer the
 * form would only refuse. A memoized callback cannot reference itself while it
 * is being initialised, and wrapping it in a ref to work around that would hide
 * what is a plain recursive call.
 *
 * The second dialog opens on the day just chosen, so the time picker is showing
 * the right date rather than the old one.
 */
function openAndroidPicker(
  part: 'date' | 'time',
  value: Date,
  commit: (part: 'date' | 'time', picked: Date) => void,
): void {
  DateTimePickerAndroid.open({
    value,
    mode: part,
    is24Hour: true,
    onChange: (event: DateTimePickerEvent, picked?: Date) => {
      if (event.type !== 'set' || picked === undefined) return;
      commit(part, picked);
      if (part === 'date') openAndroidPicker('time', picked, commit);
    },
  });
}

/** The initial wall clock for an event that already has a start. */
export function localOf(startsAt: string | null, zone: string): LocalDateTime | null {
  return startsAt === null ? null : (isoToZonedLocal(startsAt, zone) ?? null);
}

export function DateTimeField({
  label,
  value,
  zone,
  onChange,
  error,
  testID,
}: DateTimeFieldProps) {
  const theme = useTheme();
  const [open, setOpen] = useState<Open>('none');

  const commit = useCallback(
    (part: 'date' | 'time', picked: Date) => {
      const next = fromPickerDate(picked);
      const current = value ?? fromPickerDate(toPickerDate(null));
      onChange(part === 'date' ? { ...current, date: next.date } : { ...current, time: next.time });
    },
    [onChange, value],
  );

  const press = useCallback(
    (part: 'date' | 'time') => {
      if (Platform.OS === 'android') openAndroidPicker(part, toPickerDate(value), commit);
      else setOpen((current) => (current === part ? 'none' : part));
    },
    [commit, value],
  );

  return (
    <View style={{ gap: theme.space[2] }} testID={testID}>
      <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>{label}</Text>

      <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
        <Part
          onPress={() => press('date')}
          text={value?.date ?? 'Pick a date'}
          chosen={value !== null}
          invalid={error !== undefined}
          accessibilityLabel={`${label}: date`}
          testID={testID === undefined ? undefined : `${testID}-date`}
        />
        <Part
          onPress={() => press('time')}
          text={value?.time ?? 'Pick a time'}
          chosen={value !== null}
          invalid={error !== undefined}
          accessibilityLabel={`${label}: start time`}
          testID={testID === undefined ? undefined : `${testID}-time`}
        />
      </View>

      {/* The zone is stated rather than implied: these numbers are not the
          phone's clock, and a participant abroad has to be able to see that. */}
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>{zone}</Text>

      {error === undefined ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {error}
        </Text>
      )}

      {open === 'none' || Platform.OS === 'android' ? null : (
        <RNDateTimePicker
          value={toPickerDate(value)}
          mode={open}
          display={open === 'date' ? 'inline' : 'spinner'}
          onChange={(_event, picked?: Date) => {
            if (picked !== undefined) commit(open, picked);
          }}
          testID={testID === undefined ? undefined : `${testID}-picker`}
        />
      )}
    </View>
  );
}

function Part({
  onPress,
  text,
  chosen,
  invalid,
  accessibilityLabel,
  testID,
}: {
  onPress: () => void;
  text: string;
  chosen: boolean;
  invalid: boolean;
  accessibilityLabel: string;
  testID?: string | undefined;
}) {
  const theme = useTheme();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      testID={testID}
      style={{
        flex: 1,
        paddingVertical: theme.space[3],
        paddingHorizontal: theme.space[3],
        borderRadius: theme.radius.input,
        borderWidth: 1,
        borderColor: invalid ? theme.colors.danger : theme.colors.border,
        backgroundColor: theme.colors.surface,
      }}
    >
      <Text
        style={{
          ...theme.type.mono,
          color: chosen ? theme.colors.foreground : theme.colors.foregroundSubtle,
        }}
      >
        {text}
      </Text>
    </Pressable>
  );
}
