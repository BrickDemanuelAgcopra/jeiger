/**
 * `https://jeiger.app/book/:code` — a booking link a restaurant published on
 * its own site, a map listing or a social profile (P94e · TASK-094e · `RST-1`;
 * the web's `/book/:code`, feature map §22 "booking links").
 *
 * The phone claims every path on its host, so before this screen a tapped
 * booking link on a phone with JEIGER installed landed on "not found". It
 * resolves the code (`GET /restaurants/booking-links/:code`), then replaces
 * itself with the restaurant's Reserve screen carrying the code, so the hold
 * records which link the booking came from. A dead or switched-off link is the
 * same answer as one that never existed, and it is a sentence, not a 404.
 */

import { useCallback, useEffect } from 'react';
import { Text } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { business } from '@/lib/api/discovery';
import { isRefused } from '@/lib/api/refusal';
import { bookingLinkTarget } from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { readLinkCodeParam, reservePath } from '@/lib/restaurant-routes';

export default function BookingLinkScreen() {
  const theme = useTheme();
  const { code } = useLocalSearchParams<{ code: string }>();
  const linkCode = readLinkCodeParam(code);

  const load = useCallback(async (): Promise<Href | null> => {
    if (linkCode === undefined) return null;
    const target = await bookingLinkTarget(linkCode);
    if (target === null || isRefused(target)) return null;
    // The slug, so the Reserve screen resolves the listing the way it does from anywhere else.
    return reservePath((await business(target.businessId)).slug, target.code);
  }, [linkCode]);
  const read = useDatingRead(load);

  const destination = read.value;
  useEffect(() => {
    if (destination !== undefined && destination !== null) router.replace(destination);
  }, [destination]);

  return (
    <Screen testID="booking-link-screen">
      <ScreenHeader title="Book a table" />
      {read.value !== null ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <Text style={{ ...theme.type.body, padding: theme.space[4] }} testID="booking-link-dead">
          This booking link no longer works. Try searching for the restaurant on JEIGER.
        </Text>
      )}
    </Screen>
  );
}
