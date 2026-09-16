/**
 * Search for something and choose it — the venue (`EVT-4`) and the Theme
 * products (`EVT-5`) on the event form, and the venue on a counter-proposal
 * (`CS-5`).
 *
 * One component for all three, because the differences between them are a
 * search function and a cap, and three near-identical search fields is three
 * places a debounce gets tuned differently.
 *
 * ## The rows are the server's answer, and the cap is the server's number
 *
 * Nothing here decides which businesses are venue-capable or how many Themes an
 * event may carry. `GET /businesses/venues` already answers only venue-capable
 * listings, and `max` comes from `GET /events/form-rules` — which resolves
 * `event.max_theme_products` from `config` for this caller. A component holding
 * a default would be a product rule living in code, and would disagree with the
 * API the day an operator changed the row.
 *
 * ## Why the search is debounced and cancels its own answers
 *
 * A search field on a phone fires per keystroke over a mobile connection, where
 * responses arrive out of order — so the answer to "ba" can land after the
 * answer to "bar" and replace it. Each run takes a sequence number and a late
 * one is dropped, which is cheaper and more reliable than an `AbortController`
 * per keystroke.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Badge, Icon, Input, useTheme } from '@jeiger/ui-native';

import { describeError } from '@/lib/api/describe';

/** One row a search answered with. */
export interface PickerOption {
  readonly id: string;
  readonly label: string;
  readonly hint?: string | undefined;
}

export interface EntityPickerProps {
  readonly label: string;
  readonly placeholder: string;
  /** What is chosen now. One entry for a venue, up to `max` for Themes. */
  readonly selected: readonly PickerOption[];
  /** How many may be chosen. `1` makes choosing a second replace the first. */
  readonly max: number;
  readonly onChange: (next: readonly PickerOption[]) => void;
  readonly search: (term: string) => Promise<readonly PickerOption[]>;
  readonly error?: string | undefined;
  readonly testID?: string;
}

/** Long enough that a word is typed, short enough that the list feels live. */
const DEBOUNCE_MS = 300;

export function EntityPicker({
  label,
  placeholder,
  selected,
  max,
  onChange,
  search,
  error,
  testID,
}: EntityPickerProps) {
  const theme = useTheme();
  const [term, setTerm] = useState('');
  /**
   * The last answer **and the term that produced it**, in one value.
   *
   * Keeping the term with the rows means the list is *derived* — `shown` below
   * is empty whenever the field has moved on — rather than cleared by an effect.
   * An effect that called `setOptions([])` would start a second render on every
   * keystroke, and would still flash the previous term's rows for one frame.
   */
  const [answer, setAnswer] = useState<{
    readonly term: string;
    readonly rows: readonly PickerOption[];
    readonly failure: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useRef(0);

  const trimmed = term.trim();
  const searching = trimmed.length >= 2;
  const shown = answer !== null && answer.term === trimmed ? answer.rows : [];
  const searchFailure = answer !== null && answer.term === trimmed ? answer.failure : null;

  useEffect(() => {
    if (!searching) return;

    const ticket = (run.current += 1);
    const timer = setTimeout(() => {
      setBusy(true);
      void (async () => {
        try {
          const rows = await search(trimmed);
          // A late answer to an earlier keystroke is not this field's value.
          if (run.current !== ticket) return;
          setAnswer({ term: trimmed, rows, failure: null });
        } catch (caught) {
          if (run.current !== ticket) return;
          setAnswer({ term: trimmed, rows: [], failure: describeError(caught) });
        } finally {
          if (run.current === ticket) setBusy(false);
        }
      })();
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [search, searching, trimmed]);

  const choose = useCallback(
    (option: PickerOption) => {
      if (selected.some((entry) => entry.id === option.id)) return;
      onChange(max === 1 ? [option] : [...selected, option].slice(0, max));
      // Clearing the term is enough to empty the list: it is derived.
      setTerm('');
    },
    [max, onChange, selected],
  );

  const remove = useCallback(
    (id: string) => onChange(selected.filter((entry) => entry.id !== id)),
    [onChange, selected],
  );

  const full = selected.length >= max;

  return (
    <View style={{ gap: theme.space[2] }} testID={testID}>
      {selected.length === 0 ? null : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {selected.map((entry) => (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${entry.label}`}
              onPress={() => remove(entry.id)}
              testID={testID === undefined ? undefined : `${testID}-remove-${entry.id}`}
            >
              <Badge tone="neutral" size="sm">
                {`${entry.label}  ✕`}
              </Badge>
            </Pressable>
          ))}
        </View>
      )}

      <Input
        label={label}
        placeholder={full ? `${String(max)} chosen` : placeholder}
        value={term}
        onChangeText={setTerm}
        editable={!full}
        autoCorrect={false}
        autoCapitalize="none"
        error={error ?? searchFailure ?? undefined}
        hint={full ? undefined : 'Type at least two letters'}
        leading={<Icon name="search" size={16} color={theme.colors.foregroundSubtle} />}
        testID={testID === undefined ? undefined : `${testID}-input`}
      />

      {shown.length === 0 ? null : (
        <View
          style={{
            borderRadius: theme.radius.input,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface,
            overflow: 'hidden',
          }}
        >
          {shown.map((option) => (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              onPress={() => choose(option)}
              testID={testID === undefined ? undefined : `${testID}-option-${option.id}`}
              style={{ paddingVertical: theme.space[3], paddingHorizontal: theme.space[3] }}
            >
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                {option.label}
              </Text>
              {option.hint === undefined ? null : (
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {option.hint}
                </Text>
              )}
            </Pressable>
          ))}
        </View>
      )}

      {/* "Searching" is stated rather than shown as a spinner over the list:
          the list is what the person is reading, and covering it is worse than
          a line of text under the field. */}
      {busy && shown.length === 0 && searching ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          Searching…
        </Text>
      ) : null}
    </View>
  );
}
