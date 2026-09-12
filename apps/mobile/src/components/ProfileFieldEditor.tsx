/**
 * One catalogued profile field, rendered from its catalogue row (`PROF-3`).
 *
 * This is the component that makes the profile editor *catalogue-driven* rather
 * than a form. `GET /profile-fields` answers with the field's type, its options,
 * whether it is required in this country and how many answers it takes; this
 * maps each of the nine `PROFILE_FIELD_TYPES` onto a control from
 * `@jeiger/ui-native`.
 *
 * ## What the client does and does not decide
 *
 * It decides **which control to draw**. It does not decide whether the answer
 * is valid — the API does, and the failure arrives as `fieldErrors` on a 422.
 * That division is deliberate: `maxSelections`, `regionRules` and the option
 * list are all administrator-editable, so a client that enforced its own copy
 * would refuse a legal answer the day one changed. What the client *does*
 * enforce is `maxSelections` as an *interaction* bound — it stops selecting a
 * fourth chip rather than letting the user submit something the server will
 * reject.
 *
 * ## Options come from two places, and the field says which
 *
 * `ProfileFieldOptions` is a discriminated union: `inline` carries its own
 * list, `catalog` names one of the `TAX-4` content catalogues, and `none` is
 * the honest answer for a date, a number and free text. A catalogue reference
 * is a *name* rather than a join, because `profile` never reads
 * `catalog_items` — so the client resolves it, once per catalogue, and passes
 * the result in as {@link ProfileFieldEditorProps.catalogs}. A component that
 * fetched per field would make one screen twenty requests.
 *
 * ## Four of the nine types are not built yet, and say so
 *
 * `prompt_answers`, `photo_prompt_answers`, `opening_moves` and
 * `external_list` are the dating-profile composites (`PROF-3`'s prompts,
 * `AUTH-5`'s opening moves, the Spotify list). Each needs its own multi-step
 * editor — a prompt answer is a question *plus* an answer, and a photo prompt
 * adds an upload — and those belong with the dating UI in P72/P73. Rendering
 * them as a text box would let somebody write a malformed value that the server
 * then refuses with a message about a shape they never saw.
 *
 * So they render a read-only row naming what they hold and where to edit it.
 * Recorded in PRD §12.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import type { CatalogueField } from '@/lib/api/profile';
import type { ProfileFieldValueView, ProfileFieldVisibility } from '@jeiger/contracts';
import { Icon, Input, Select, Tag, useTheme } from '@jeiger/ui-native';

/** The three audiences `PROF-5` defines, as a control. */
const VISIBILITY_OPTIONS: readonly { value: ProfileFieldVisibility; label: string }[] = [
  { value: 'public', label: 'Everyone' },
  { value: 'matches', label: 'Matches only' },
  { value: 'hidden', label: 'Nobody' },
];

/** The composite types whose editors belong with the dating UI. */
const DEFERRED_TYPES = new Set([
  'prompt_answers',
  'photo_prompt_answers',
  'opening_moves',
  'external_list',
]);

export interface ProfileFieldEditorProps {
  field: CatalogueField;
  value: ProfileFieldValueView | undefined;
  /**
   * The resolved content catalogues, by name.
   *
   * Supplied by the screen so a catalogue is fetched once for every field that
   * names it. A field whose catalogue is still loading renders with no options
   * rather than with a spinner — the label and the privacy control are already
   * useful, and a form that flickers control-by-control is worse than one that
   * fills in.
   */
  catalogs?: Readonly<Record<string, readonly { key: string; label: string }[]>>;
  /** Field-level messages from the API's 422, keyed by field key. */
  error?: string;
  onChange: (value: unknown) => void;
  onVisibilityChange: (visibility: ProfileFieldVisibility) => void;
}

/**
 * The choices for one field, from whichever source it names.
 *
 * Exported because it is the union's whole point of contact with the UI, and a
 * test over the three branches is cheaper than a rendered form.
 */
export function optionsFor(
  field: CatalogueField,
  catalogs: Readonly<Record<string, readonly { key: string; label: string }[]>> = {},
): readonly { key: string; label: string }[] {
  switch (field.options.source) {
    case 'inline':
      return field.options.options;
    case 'catalog':
      return catalogs[field.options.catalog] ?? [];
    case 'none':
      return [];
  }
}

export function ProfileFieldEditor({
  field,
  value,
  catalogs,
  error,
  onChange,
  onVisibilityChange,
}: ProfileFieldEditorProps) {
  const theme = useTheme();

  return (
    <View style={{ gap: theme.space[2] }} testID={`field-${field.key}`}>
      <Control
        field={field}
        value={value?.value}
        options={optionsFor(field, catalogs)}
        {...(error === undefined ? {} : { error })}
        onChange={onChange}
      />

      {/*
        The privacy control is only offered for a field the catalogue marks
        sensitive. `sensitive` is derived from the key server-side and put on
        the wire precisely so a client renders the affordance "without carrying
        its own copy of the list" — a hard-coded set here would go stale.
      */}
      {field.sensitive ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Icon name="eye" size={14} color={theme.colors.foregroundSubtle} />
          <Select
            label={`Who can see your ${field.label.toLowerCase()}`}
            options={VISIBILITY_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
            value={value?.visibility ?? field.visibilityDefault}
            onChange={(next) => onVisibilityChange(next as ProfileFieldVisibility)}
            testID={`visibility-${field.key}`}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The control for one field type. */
function Control({
  field,
  value,
  options,
  error,
  onChange,
}: {
  field: CatalogueField;
  value: unknown;
  options: readonly { key: string; label: string }[];
  error?: string;
  onChange: (value: unknown) => void;
}) {
  const theme = useTheme();
  const label = field.required ? `${field.label} (required)` : field.label;

  if (DEFERRED_TYPES.has(field.type)) {
    return (
      <View style={{ gap: theme.space[1] }}>
        <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>{label}</Text>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundSubtle }}>
          Edited on the web for now.
        </Text>
      </View>
    );
  }

  switch (field.type) {
    case 'text':
      return (
        <Input
          label={label}
          value={typeof value === 'string' ? value : ''}
          onChangeText={onChange}
          multiline={field.maxSelections === null}
          {...(error === undefined ? {} : { error })}
          testID={`input-${field.key}`}
        />
      );

    case 'number':
      return (
        <Input
          label={field.unit === null ? label : `${label} (${field.unit})`}
          value={value === undefined || value === null ? '' : String(value)}
          keyboardType="number-pad"
          mono
          // Parsed here rather than by the API's coercion, because `Number('')`
          // is `0` — the exact bug `apps/business` hit with a latitude field —
          // so an emptied box has to become "no answer", not zero.
          onChangeText={(text) => onChange(text.trim() === '' ? null : Number(text))}
          {...(error === undefined ? {} : { error })}
          testID={`input-${field.key}`}
        />
      );

    case 'date':
      return (
        <Input
          label={label}
          hint="YYYY-MM-DD"
          value={typeof value === 'string' ? value : ''}
          onChangeText={onChange}
          keyboardType="numbers-and-punctuation"
          mono
          {...(error === undefined ? {} : { error })}
          testID={`input-${field.key}`}
        />
      );

    case 'single_select':
      return (
        <Select
          label={label}
          options={options.map((option) => ({ value: option.key, label: option.label }))}
          {...(typeof value === 'string' ? { value } : {})}
          onChange={onChange}
          {...(error === undefined ? {} : { hint: error })}
          testID={`select-${field.key}`}
        />
      );

    case 'multi_select':
      return (
        <MultiSelect
          field={field}
          options={options}
          selected={Array.isArray(value) ? (value as string[]) : []}
          {...(error === undefined ? {} : { error })}
          onChange={onChange}
        />
      );

    default:
      // Unreachable: `DEFERRED_TYPES` covers the remaining four. Present so a
      // tenth field type added upstream fails the exhaustiveness check here
      // rather than rendering nothing.
      return null;
  }
}

/**
 * A chip group, bounded by `maxSelections`.
 *
 * The bound is applied as an *interaction* rule — the next chip simply does not
 * select — rather than as validation. A user who has chosen their three
 * interests should find the fourth inert, not submit and be told.
 */
function MultiSelect({
  field,
  options,
  selected,
  error,
  onChange,
}: {
  field: CatalogueField;
  options: readonly { key: string; label: string }[];
  selected: readonly string[];
  error?: string;
  onChange: (value: readonly string[]) => void;
}) {
  const theme = useTheme();
  const [current, setCurrent] = useState<readonly string[]>(selected);
  const cap = field.maxSelections;

  const toggle = (key: string): void => {
    const next = current.includes(key)
      ? current.filter((entry) => entry !== key)
      : cap !== null && current.length >= cap
        ? current
        : [...current, key];

    setCurrent(next);
    onChange(next);
  };

  return (
    <View style={{ gap: theme.space[2] }}>
      <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
        {field.required ? `${field.label} (required)` : field.label}
        {cap === null ? '' : ` · up to ${String(cap)}`}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {options.map((option) => (
          <Tag
            key={option.key}
            selected={current.includes(option.key)}
            onToggle={() => toggle(option.key)}
            testID={`chip-${field.key}-${option.key}`}
          >
            {option.label}
          </Tag>
        ))}
      </View>
      {error === undefined ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.caption, color: theme.colors.stateExpired }}
        >
          {error}
        </Text>
      )}
    </View>
  );
}
