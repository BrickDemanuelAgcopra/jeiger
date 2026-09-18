/**
 * Filters — who the deck and Discover show (`DATE-2`, P73).
 *
 * Basic filters are self-service and never gated. The advanced and ethnicity
 * tiers are drawn from the view's own `access` answer: controls when allowed,
 * the upgrade notice for the refusing step when not — the fields and their
 * tiers are catalogue data (`profile_fields.premium`), never a list here.
 * Who the viewer wants to date is edited on their profile and only shown here.
 */

import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type {
  DatingAdvancedFilters,
  DatingBasicFilters,
  DatingFilterField,
  DatingFiltersView,
} from '@jeiger/contracts';
import { Button, Input, Switch, Tag, useTheme } from '@jeiger/ui-native';

import { Notice, RefusedSection, UpgradeNotice } from '@/components/dating/parts';
import { ErrorState, Loading } from '@/components/Screen';
import {
  filters,
  isRefused,
  refusalOf,
  saveAdvancedFilters,
  saveBasicFilters,
  type Read,
} from '@/lib/api/dating';
import { useDatingRead } from '@/lib/dating/use-dating-read';

const numberOrNull = (text: string): number | null => {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : Number.NaN;
};

export default function FiltersScreen() {
  const theme = useTheme();
  const read = useDatingRead<Read<DatingFiltersView>>(filters);

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }
  const view = read.value;
  if (view === null) return <Notice>Your filters cannot be shown right now.</Notice>;
  if (isRefused(view)) {
    return (
      <View style={{ padding: theme.space[4] }}>
        <RefusedSection refused={view} feature="Filters" />
      </View>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[5] }}
      testID="dating-filters"
    >
      <BasicFilters initial={view.basic} />
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
        Who you want to date is set on your dating profile.
      </Text>
      <AdvancedFilters view={view} onSaved={() => void read.reload()} />
    </ScrollView>
  );
}

function BasicFilters({ initial }: { initial: DatingBasicFilters }) {
  const theme = useTheme();
  const [ageMin, setAgeMin] = useState(initial.ageMin?.toString() ?? '');
  const [ageMax, setAgeMax] = useState(initial.ageMax?.toString() ?? '');
  const [distance, setDistance] = useState(initial.distanceKm?.toString() ?? '');
  const [flags, setFlags] = useState({
    verifiedOnly: initial.verifiedOnly,
    similarInterests: initial.similarInterests,
    showOthersWhenExhausted: initial.showOthersWhenExhausted,
  });
  const [state, setState] = useState<{ saving: boolean; message: string | null }>({
    saving: false,
    message: null,
  });

  const save = async (): Promise<void> => {
    setState({ saving: true, message: null });
    try {
      await saveBasicFilters({
        ageMin: numberOrNull(ageMin),
        ageMax: numberOrNull(ageMax),
        distanceKm: numberOrNull(distance),
        languages: initial.languages,
        ...flags,
      });
      setState({ saving: false, message: 'Saved.' });
    } catch (caught) {
      // A local parse failure is a ZodError; anything else is the API's sentence.
      const message =
        caught instanceof Error && caught.name === 'ZodError'
          ? 'Check the ages and distance: whole numbers, the minimum no higher than the maximum.'
          : refusalOf(caught, 'Those filters could not be saved.').message;
      setState({ saving: false, message });
    }
  };

  return (
    <View style={{ gap: theme.space[3] }}>
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Basic</Text>
      <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
        <View style={{ flex: 1 }}>
          <Input
            label="Min age"
            value={ageMin}
            onChangeText={setAgeMin}
            keyboardType="number-pad"
          />
        </View>
        <View style={{ flex: 1 }}>
          <Input
            label="Max age"
            value={ageMax}
            onChangeText={setAgeMax}
            keyboardType="number-pad"
          />
        </View>
      </View>
      <Input
        label="Distance (km)"
        hint="Empty uses the default for your area."
        value={distance}
        onChangeText={setDistance}
        keyboardType="number-pad"
      />
      <Switch
        label="Verified people only"
        checked={flags.verifiedOnly}
        onChange={(verifiedOnly) => setFlags((previous) => ({ ...previous, verifiedOnly }))}
      />
      <Switch
        label="At least one interest in common"
        checked={flags.similarInterests}
        onChange={(similarInterests) => setFlags((previous) => ({ ...previous, similarInterests }))}
      />
      <Switch
        label="Show others if I run out"
        checked={flags.showOthersWhenExhausted}
        onChange={(showOthersWhenExhausted) =>
          setFlags((previous) => ({ ...previous, showOthersWhenExhausted }))
        }
      />
      {state.message === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
        >
          {state.message}
        </Text>
      )}
      <Button loading={state.saving} onPress={() => void save()} testID="filters-save">
        Save filters
      </Button>
    </View>
  );
}

function AdvancedFilters({ view, onSaved }: { view: DatingFiltersView; onSaved: () => void }) {
  const theme = useTheme();
  const [value, setValue] = useState<DatingAdvancedFilters>(view.advanced);
  const [state, setState] = useState<{ saving: boolean; message: string | null }>({
    saving: false,
    message: null,
  });

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- a re-read replaces the edit base
    setValue(view.advanced);
  }, [view.advanced]);

  const tiers = [
    { tier: 'advanced' as const, label: 'Advanced filters', access: view.access.advanced },
    { tier: 'ethnicity' as const, label: 'The ethnicity filter', access: view.access.ethnicity },
  ];
  const editable = tiers.some(
    (entry) => entry.access.allowed && view.fields.some((field) => field.tier === entry.tier),
  );

  const save = async (): Promise<void> => {
    setState({ saving: true, message: null });
    try {
      await saveAdvancedFilters(value);
      setState({ saving: false, message: 'Saved.' });
      onSaved();
    } catch (caught) {
      setState({
        saving: false,
        message: refusalOf(caught, 'Those filters could not be saved.').message,
      });
    }
  };

  return (
    <View style={{ gap: theme.space[3] }}>
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Advanced</Text>
      {tiers.map((entry) => {
        const fields = view.fields.filter((field) => field.tier === entry.tier);
        if (fields.length === 0) return null;
        if (!entry.access.allowed) {
          return (
            <UpgradeNotice key={entry.tier} feature={entry.label} reason={entry.access.reason} />
          );
        }
        return fields.map((field) => (
          <FieldControl
            key={field.key}
            field={field}
            value={value[field.key]}
            onChange={(next) =>
              setValue((previous) => {
                const copy = { ...previous };
                if (next === undefined) delete copy[field.key];
                else copy[field.key] = next;
                return copy;
              })
            }
          />
        ));
      })}
      {state.message === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
        >
          {state.message}
        </Text>
      )}
      {editable ? (
        <Button variant="outline" loading={state.saving} onPress={() => void save()}>
          Save advanced filters
        </Button>
      ) : null}
    </View>
  );
}

function FieldControl({
  field,
  value,
  onChange,
}: {
  field: DatingFilterField;
  value: DatingAdvancedFilters[string] | undefined;
  onChange: (next: DatingAdvancedFilters[string] | undefined) => void;
}) {
  const theme = useTheme();
  const label = field.unit === null ? field.label : `${field.label} (${field.unit})`;

  if (field.type === 'number') {
    const range = value !== undefined && !Array.isArray(value) ? value : {};
    const set = (bound: 'min' | 'max', text: string) => {
      const parsed = numberOrNull(text);
      const next = { ...range, [bound]: parsed ?? undefined };
      if (parsed === null) delete next[bound];
      onChange(next.min === undefined && next.max === undefined ? undefined : next);
    };
    return (
      <View style={{ gap: theme.space[1] }}>
        <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>{label}</Text>
        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <View style={{ flex: 1 }}>
            <Input
              label="Min"
              value={range.min?.toString() ?? ''}
              onChangeText={(text) => set('min', text)}
              keyboardType="numeric"
            />
          </View>
          <View style={{ flex: 1 }}>
            <Input
              label="Max"
              value={range.max?.toString() ?? ''}
              onChangeText={(text) => set('max', text)}
              keyboardType="numeric"
            />
          </View>
        </View>
      </View>
    );
  }

  const chosen = Array.isArray(value) ? value : [];
  return (
    <View style={{ gap: theme.space[1] }}>
      <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>{label}</Text>
      {field.options === null || field.options.length === 0 ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          No options to choose from yet.
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[1] }}>
          {field.options.map((option) => (
            <Tag
              key={option.key}
              selected={chosen.includes(option.key)}
              onToggle={(selected) => {
                const next = selected
                  ? [...chosen, option.key]
                  : chosen.filter((key) => key !== option.key);
                onChange(next.length === 0 ? undefined : next);
              }}
            >
              {option.label}
            </Tag>
          ))}
        </View>
      )}
    </View>
  );
}
