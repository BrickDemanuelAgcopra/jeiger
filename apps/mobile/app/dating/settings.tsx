/**
 * Travel, Snooze and Incognito — where a dater appears, and to whom (`DATE-7`, P73).
 *
 * The rule of the three is the web's (P72): **turning something on may be
 * gated, turning it off never is**. Travel Mode is `@Requires('geo.travel_mode')`
 * and offered from the catalogue's enabled cities; Incognito is
 * `@Requires('dating.incognito')`; Snooze offers exactly `snooze.durations`
 * (the view carries them) and the `snooze_statuses` catalogue. Coming home,
 * waking up and switching Incognito off are always one tap.
 *
 * Travel moves where a dater *appears*; the home region's rules still apply
 * (P70). Nothing here says so in code — it is a sentence.
 */

import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { DatingVisibility, MyTravel, TravelCity } from '@jeiger/contracts';
import { Button, Select, Switch, useTheme } from '@jeiger/ui-native';

import { Notice, RefusedSection } from '@/components/dating/parts';
import { ErrorState, Loading } from '@/components/Screen';
import {
  endTravel,
  isRefused,
  refusalOf,
  setIncognito,
  snooze,
  startTravel,
  travel,
  travelCities,
  visibility,
  wake,
  type Read,
} from '@/lib/api/dating';
import { catalogOptions } from '@/lib/api/discovery';
import { useDatingRead } from '@/lib/dating/use-dating-read';

interface SettingsState {
  readonly visibility: Read<DatingVisibility>;
  readonly travel: Read<MyTravel>;
  readonly cities: readonly TravelCity[];
  readonly statuses: readonly { key: string; label: string }[];
}

async function readSettings(): Promise<SettingsState> {
  const [vis, trip, cities, statuses] = await Promise.all([
    visibility(),
    travel(),
    travelCities(),
    catalogOptions('snooze_statuses').catch(() => []),
  ]);
  return {
    visibility: vis,
    travel: trip,
    cities,
    statuses: statuses.map((item) => ({ key: item.key, label: item.label })),
  };
}

const hoursLabel = (hours: number | null): string =>
  hours === null ? 'Until I turn it off' : hours === 1 ? '1 hour' : `${String(hours)} hours`;

export default function DatingSettingsScreen() {
  const theme = useTheme();
  const read = useDatingRead(readSettings);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [duration, setDuration] = useState('');
  const [statusKey, setStatusKey] = useState('');
  const [city, setCity] = useState('');

  const act = async (name: string, write: () => Promise<unknown>, fallback: string) => {
    setBusy(name);
    setMessage(null);
    try {
      await write();
      await read.reload();
    } catch (caught) {
      setMessage(refusalOf(caught, fallback).message);
    } finally {
      setBusy(null);
    }
  };

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }

  const { visibility: vis, travel: trip, cities, statuses } = read.value;
  if (isRefused(vis)) {
    return (
      <View style={{ padding: theme.space[4] }}>
        <RefusedSection refused={vis} feature="Snooze and Incognito" />
      </View>
    );
  }

  const heading = { ...theme.type.h3, color: theme.colors.foreground };
  const body = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[6] }}
      testID="dating-settings"
    >
      {message === null ? null : (
        <Notice tone="warning" testID="dating-settings-error">
          {message}
        </Notice>
      )}

      {vis === null ? null : (
        <View style={{ gap: theme.space[2] }} testID="snooze-section">
          <Text style={heading}>Snooze</Text>
          <Text style={body}>
            Hide from People and Discover for a while. Your chats stay open and your matches see
            that you are away.
          </Text>
          {vis.snooze === null ? (
            <>
              <Select
                label="For how long"
                placeholder="Choose…"
                options={vis.durations.map((hours) => ({
                  value: hours === null ? 'indefinite' : String(hours),
                  label: hoursLabel(hours),
                }))}
                value={duration}
                onChange={setDuration}
              />
              {statuses.length === 0 ? null : (
                <Select
                  label="Away status"
                  options={[
                    { value: '', label: 'None' },
                    ...statuses.map((item) => ({ value: item.key, label: item.label })),
                  ]}
                  value={statusKey}
                  onChange={setStatusKey}
                />
              )}
              <Button
                disabled={duration === ''}
                loading={busy === 'snooze'}
                onPress={() =>
                  void act(
                    'snooze',
                    () =>
                      snooze({
                        durationHours: duration === 'indefinite' ? null : Number(duration),
                        ...(statusKey === '' ? {} : { statusKey }),
                      }),
                    'Snooze could not be turned on.',
                  )
                }
              >
                Snooze
              </Button>
            </>
          ) : (
            <>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                {vis.snooze.until === null
                  ? 'You are snoozed until you turn it off.'
                  : `You are snoozed until ${new Date(vis.snooze.until).toLocaleString()}.`}
              </Text>
              <Button
                variant="outline"
                loading={busy === 'wake'}
                onPress={() => void act('wake', wake, 'Snooze could not be turned off.')}
              >
                Wake up now
              </Button>
            </>
          )}
        </View>
      )}

      {vis === null ? null : (
        <View style={{ gap: theme.space[2] }} testID="incognito-section">
          <Text style={heading}>Incognito</Text>
          <Text style={body}>Only people you like can see you.</Text>
          <Switch
            label={vis.incognito ? 'Incognito is on.' : 'Incognito is off.'}
            tone="uv"
            checked={vis.incognito}
            disabled={busy === 'incognito'}
            onChange={(on) =>
              void act('incognito', () => setIncognito(on), 'Incognito could not be changed.')
            }
          />
        </View>
      )}

      <View style={{ gap: theme.space[2] }} testID="travel-section">
        <Text style={heading}>Travel Mode</Text>
        <Text style={body}>
          Meet people in another city before you get there. Your home region’s rules still apply.
        </Text>
        {trip !== null && !isRefused(trip) && trip.active && trip.city !== null ? (
          <>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
              {`You appear in ${trip.city.name}.`}
            </Text>
            <Button
              variant="outline"
              loading={busy === 'home'}
              onPress={() => void act('home', endTravel, 'Travel Mode could not be turned off.')}
            >
              Come home
            </Button>
          </>
        ) : cities.length === 0 ? (
          <Text style={body}>No destinations are available yet.</Text>
        ) : (
          <>
            <Select
              label="Destination"
              placeholder="Choose…"
              options={cities.map((item) => ({ value: item.locationId, label: item.name }))}
              value={city}
              onChange={setCity}
            />
            <Button
              disabled={city === ''}
              loading={busy === 'travel'}
              onPress={() =>
                void act('travel', () => startTravel(city), 'Travel Mode could not be turned on.')
              }
            >
              Travel
            </Button>
          </>
        )}
      </View>
    </ScrollView>
  );
}
