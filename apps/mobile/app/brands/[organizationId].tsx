/**
 * `jeiger://brands/:organizationId` — a brand's page and its store locator
 * (TASK-336 · `ADS-5`, PRD §12 q973; the web's `/brands/:organizationId`).
 *
 * Open to a signed-out person, like a listing: the brand's name and words,
 * then its live locations, each opening its own listing. In name order until
 * somebody presses "Find the nearest" — the position is asked for by that
 * press and never by opening the screen (`brand-locator.ts`) — and then the
 * API orders them nearest first and says how far each is.
 *
 * The point is held in a ref for the life of the screen, not in state and not
 * in storage: the read that runs on focus reuses it, so coming back from a
 * listing keeps the order, and leaving the screen forgets it.
 */

import { useCallback, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { organizationDistanceKm } from '@jeiger/contracts';
import { Button, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { organizationPage, type BrandOrigin } from '@/lib/api/organization-page';
import { locateForBrand } from '@/lib/brand-locator';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { firstParam } from '@/lib/listing-routes';

/** "3 locations", as the web's `brandPage.count`. */
function countLabel(count: number): string {
  if (count === 0) return 'No locations yet';
  return count === 1 ? '1 location' : `${String(count)} locations`;
}

export default function BrandScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ organizationId: string }>();
  const organizationId = firstParam(params.organizationId);
  const origin = useRef<BrandOrigin | null>(null);
  /** What the last press of the locator came to; `idle` before any. */
  const [located, setLocated] = useState<'idle' | 'point' | 'none'>('idle');
  const [locating, setLocating] = useState(false);

  const load = useCallback(
    async () => organizationPage(organizationId ?? '', origin.current),
    [organizationId],
  );
  const read = useDatingRead(load);
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  const subtle = { ...theme.type.caption, color: theme.colors.foregroundSubtle };

  const locate = async (): Promise<void> => {
    setLocating(true);
    try {
      const found = await locateForBrand();
      origin.current = found.kind === 'point' ? found.origin : null;
      setLocated(found.kind);
      await read.reload();
    } finally {
      setLocating(false);
    }
  };

  const byName = async (): Promise<void> => {
    origin.current = null;
    setLocated('idle');
    await read.reload();
  };

  if (read.value === undefined) {
    return (
      <Screen testID="brand-screen">
        <ScreenHeader title="Brand" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const brand = read.value;
  if (brand === null) {
    return (
      <Screen testID="brand-screen">
        <ScreenHeader title="Brand" />
        <Text style={{ ...muted, padding: theme.space[4] }} testID="brand-not-found">
          This brand could not be found.
        </Text>
      </Screen>
    );
  }

  return (
    <Screen insetBottom testID="brand-screen">
      <ScreenHeader title={brand.name} subtitle={countLabel(brand.locationCount)} />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
        {brand.description === null ? null : <Text style={muted}>{brand.description}</Text>}

        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {located === 'point' ? 'Nearest to you' : 'Locations'}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          <Button
            variant="secondary"
            size="sm"
            loading={locating}
            onPress={() => void locate()}
            testID="brand-locate"
          >
            {located === 'point' ? 'Use my location again' : 'Find the nearest'}
          </Button>
          {located === 'point' ? (
            <Button variant="ghost" size="sm" onPress={() => void byName()} testID="brand-by-name">
              List by name
            </Button>
          ) : null}
        </View>
        {located === 'none' ? (
          <Text accessibilityLiveRegion="polite" style={muted} testID="brand-locate-refused">
            Your location was not shared, so the list is in name order.
          </Text>
        ) : null}

        {brand.locations.length === 0 ? (
          <Text style={muted} testID="brand-no-locations">
            This brand has no location open here yet.
          </Text>
        ) : (
          brand.locations.map((location) => (
            <Card
              variant="glass"
              key={location.businessId}
              onPress={() => router.push(`/biz/${encodeURIComponent(location.slug)}`)}
              accessibilityLabel={`Open ${location.name}`}
              testID={`brand-location-${location.businessId}`}
            >
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                  {location.name}
                </Text>
                {location.addressLine === null ? null : (
                  <Text style={muted}>{location.addressLine}</Text>
                )}
                {location.distanceMetres === null ? null : (
                  <Text style={subtle} testID={`brand-distance-${location.businessId}`}>
                    {`${String(organizationDistanceKm(location.distanceMetres))} km away`}
                  </Text>
                )}
              </View>
            </Card>
          ))
        )}
        {brand.locationCount > brand.locations.length ? (
          <Text style={subtle}>
            {`Showing ${String(brand.locations.length)} of ${String(brand.locationCount)} locations.`}
          </Text>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
