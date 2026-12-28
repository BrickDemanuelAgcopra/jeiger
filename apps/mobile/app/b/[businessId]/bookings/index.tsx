/**
 * Venue bookings — `/b/:businessId/bookings` (TASK-311 · `RST-4`, `BIZ-14`):
 * the requests waiting on this venue, or what it has already accepted, from now
 * on. The week and per-court calendars stay on the dashboard.
 */

import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { dashboardPath, eventZone, type VenueBooking } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { LinkRow } from '@/components/business/LinkRow';
import { Line, Notice } from '@/components/business/parts';
import { Chip } from '@/components/restaurant/parts';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { venueBookings, venueFacts } from '@/lib/api/business-bookings';
import { VENUE_BOOKING_STATUS } from '@/lib/business/booking-copy';
import { useRead } from '@/lib/business/use-read';
import { dashboardUrl, openOnSite } from '@/lib/for-business';
import { bookingWhenLabel, peopleLabel } from '@/lib/reservation-copy';

/** What each list asks the API for; `waiting` is `venueBookingAwaitsVenue`'s two. */
const LISTS = {
  waiting: ['requested', 'proposed_time'],
  accepted: ['accepted'],
} as const satisfies Record<string, readonly VenueBooking['status'][]>;

export default function BusinessBookingsScreen() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'bookings')}
      title="Venue bookings"
      permission="permission.reservation.manage"
    >
      {(business) => <Bookings key={business.id} businessId={business.id} name={business.name} />}
    </BusinessFrame>
  );
}

function Bookings({ businessId, name }: { readonly businessId: string; readonly name: string }) {
  const theme = useTheme();
  const [list, setList] = useState<keyof typeof LISTS>('waiting');
  const [refreshing, setRefreshing] = useState(false);

  const read = useCallback(async () => {
    const from = new Date().toISOString();
    const [facts, ...pages] = await Promise.all([
      venueFacts(businessId),
      ...LISTS[list].map((status) => venueBookings(businessId, { status, from })),
    ]);
    // Sorted in place, on the copy `flatMap` made: Hermes has no `toSorted`.
    const items = pages.flatMap((page) => page.items);
    items.sort((a, b) => Date.parse(a.slotStart) - Date.parse(b.slotStart));
    return {
      zone: eventZone(facts.timezone),
      items,
      cut: pages.some((page) => page.total > page.items.length),
    };
  }, [businessId, list]);
  const { state, reload } = useRead(read);

  return (
    <Screen insetBottom testID="business-bookings">
      <ScreenHeader title="Venue bookings" subtitle={name} />
      <View
        style={{
          flexDirection: 'row',
          gap: theme.space[2],
          paddingHorizontal: theme.space[3],
          paddingBottom: theme.space[2],
        }}
      >
        <Chip
          label="Needs an answer"
          selected={list === 'waiting'}
          onPress={() => setList('waiting')}
          testID="bookings-waiting"
        />
        <Chip
          label="Accepted"
          selected={list === 'accepted'}
          onPress={() => setList('accepted')}
          testID="bookings-accepted"
        />
      </View>

      {state.kind === 'loading' ? (
        <Loading />
      ) : state.kind === 'failed' ? (
        <ErrorState message={state.message} onRetry={() => void reload()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: theme.space[3], gap: theme.space[2] }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void reload().finally(() => setRefreshing(false));
              }}
            />
          }
        >
          <Notice message={state.stale} testID="bookings-problem" />
          {state.value.items.length === 0 ? (
            <EmptyState
              icon="calendar"
              title={list === 'waiting' ? 'Nothing is waiting on you' : 'Nothing accepted ahead'}
              testID="bookings-empty"
            />
          ) : (
            <>
              <Line muted parts={[`Times are the venue’s own (${state.value.zone}).`]} />
              {state.value.items.map((booking) => (
                <LinkRow
                  key={booking.id}
                  icon="calendar"
                  label={booking.eventTitle ?? 'Untitled event'}
                  detail={`${bookingWhenLabel(booking.slotStart, state.value.zone)} · ${peopleLabel(booking.partySize)}`}
                  badge={VENUE_BOOKING_STATUS[booking.status].label}
                  onPress={() =>
                    router.push(dashboardPath(businessId, 'bookings', booking.id) as never)
                  }
                  testID={`booking-${booking.id}`}
                />
              ))}
            </>
          )}
          {state.value.cut ? (
            <Line muted parts={['There are more than fit here. See the dashboard.']} />
          ) : null}
          <LinkRow
            icon="layout-grid"
            label="Calendar and tournament requests"
            external
            onPress={() => void openOnSite(dashboardUrl(dashboardPath(businessId, 'bookings')))}
            testID="bookings-dashboard"
          />
        </ScrollView>
      )}
    </Screen>
  );
}
