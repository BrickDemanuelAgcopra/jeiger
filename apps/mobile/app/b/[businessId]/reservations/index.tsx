/**
 * The day's reservations — `/b/:businessId/reservations` (TASK-311 · `RST-1`,
 * `BIZ-14`): one day at a time, on the venue's own clock, and what a reservation
 * alert opens.
 *
 * Each booking offers `hostReservationActionsFor`, the table the API's own
 * transition check is made from. "No-show" waits for the grace the API answers;
 * when that cannot be read it is not offered, because the API might refuse it.
 */

import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  addCalendarDays,
  dashboardPath,
  eventZone,
  hostReservationActionsFor,
  type BusinessReservation,
  type CalendarDate,
  type ReservationHostActionName,
} from '@jeiger/contracts';
import { formatMoney, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { HostActions } from '@/components/business/HostActions';
import { LinkRow } from '@/components/business/LinkRow';
import { BookTabs, BookingCard, CallButton, Line, Notice } from '@/components/business/parts';
import { Chip } from '@/components/restaurant/parts';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import {
  actOnReservation,
  noShowGraceMinutes,
  reservationsIn,
  venueFacts,
} from '@/lib/api/business-bookings';
import { refusalOf } from '@/lib/api/refusal';
import {
  BOOK_STATUS,
  RESERVATION_ACTION,
  RESERVATION_SOURCE_LABEL,
  counted,
  requestLabel,
} from '@/lib/business/booking-copy';
import { useRead } from '@/lib/business/use-read';
import { startingOn, venueDateOf, windowOfVenueDay } from '@/lib/business/venue-day';
import { dashboardUrl, openOnSite } from '@/lib/for-business';
import { dayLabel, peopleLabel, slotTimeLabel } from '@/lib/reservation-copy';

export default function BusinessReservationsScreen() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'reservations')}
      title="Reservations"
      permission="permission.reservation.manage"
    >
      {(business) => <Book key={business.id} businessId={business.id} name={business.name} />}
    </BusinessFrame>
  );
}

function Book({ businessId, name }: { readonly businessId: string; readonly name: string }) {
  const theme = useTheme();
  // `null` is today at the venue, which only the venue's zone can name.
  const [chosen, setChosen] = useState<CalendarDate | null>(null);
  const [acting, setActing] = useState<{ id: string; name: ReservationHostActionName } | null>(
    null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const now = useMinute();

  const read = useCallback(async () => {
    const [facts, grace] = await Promise.all([
      venueFacts(businessId),
      noShowGraceMinutes(businessId).catch(() => null),
    ]);
    const zone = eventZone(facts.timezone);
    const date = chosen ?? venueDateOf(new Date().toISOString(), zone);
    const page = await reservationsIn(businessId, windowOfVenueDay(date, zone));
    return {
      zone,
      date,
      grace,
      bookings: startingOn(page.items, date, zone),
      cut: page.total > page.items.length,
    };
  }, [businessId, chosen]);
  const { state, reload } = useRead(read);

  const act = async (
    booking: BusinessReservation,
    action: ReservationHostActionName,
  ): Promise<void> => {
    setActing({ id: booking.id, name: action });
    setProblem(null);
    try {
      await actOnReservation(businessId, booking.id, action);
    } catch (caught) {
      setProblem(refusalOf(caught, 'That could not be saved.').message);
    }
    // After a refusal too: a colleague may have acted first.
    await reload();
    setActing(null);
  };

  const step = (date: CalendarDate | null): void => {
    setProblem(null);
    setChosen(date);
  };

  return (
    <Screen insetBottom testID="business-reservations">
      <ScreenHeader title="Reservations" subtitle={name} />
      <BookTabs businessId={businessId} active="book" />

      {state.kind === 'loading' ? (
        <Loading />
      ) : state.kind === 'failed' ? (
        <ErrorState message={state.message} onRetry={() => void reload()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: theme.space[3], gap: theme.space[3] }}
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
          <View style={{ gap: theme.space[2] }}>
            <Text
              accessibilityRole="header"
              style={{ ...theme.type.title, color: theme.colors.foreground }}
              testID="book-day"
            >
              {dayLabel(state.value.date)}
            </Text>
            <Line muted parts={[`Times are the venue’s own (${state.value.zone}).`]} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
              <Chip
                label="Previous day"
                onPress={() => step(addCalendarDays(state.value.date, -1))}
                testID="book-previous"
              />
              <Chip
                label="Today"
                selected={chosen === null}
                onPress={() => step(null)}
                testID="book-today"
              />
              <Chip
                label="Next day"
                onPress={() => step(addCalendarDays(state.value.date, 1))}
                testID="book-next"
              />
            </View>
          </View>

          <Notice message={problem ?? state.stale} testID="book-problem" />

          {state.value.bookings.length === 0 ? (
            <EmptyState icon="calendar" title="Nothing booked for this day" testID="book-empty" />
          ) : (
            state.value.bookings.map((booking) => (
              <Reservation
                key={booking.id}
                booking={booking}
                zone={state.value.zone}
                offered={hostReservationActionsFor({
                  status: booking.status,
                  startsAt: new Date(booking.startsAt),
                  now,
                  graceMinutes: state.value.grace ?? Number.POSITIVE_INFINITY,
                })}
                busy={acting?.id === booking.id ? acting.name : null}
                disabled={acting !== null}
                onAct={(action) => void act(booking, action)}
              />
            ))
          )}
          {state.value.cut ? (
            <Line muted parts={['This day has more bookings than fit here. See the dashboard.']} />
          ) : null}

          <LinkRow
            icon="calendar-plus"
            label="Take a booking"
            detail="Also the floor plan, shifts and booking terms"
            external
            onPress={() => void openOnSite(dashboardUrl(dashboardPath(businessId, 'reservations')))}
            testID="book-dashboard"
          />
        </ScrollView>
      )}
    </Screen>
  );
}

function Reservation({
  booking,
  zone,
  offered,
  busy,
  disabled,
  onAct,
}: {
  readonly booking: BusinessReservation;
  readonly zone: string;
  readonly offered: readonly ReservationHostActionName[];
  readonly busy: ReservationHostActionName | null;
  readonly disabled: boolean;
  readonly onAct: (action: ReservationHostActionName) => void;
}) {
  const guest = booking.guestName ?? 'No name given';
  const { visits, noShows, lateCancels } = booking.guestHistory;
  return (
    <BookingCard
      title={`${slotTimeLabel(booking.startsAt, zone)} to ${slotTimeLabel(booking.endsAt, zone)}`}
      status={BOOK_STATUS[booking.status]}
      testID={`reservation-${booking.id}`}
    >
      <Line
        parts={[
          guest,
          peopleLabel(booking.partySize),
          booking.areaName,
          booking.areaGuaranteed ? 'Area guaranteed' : null,
        ]}
      />
      <Line muted parts={[`Code ${booking.code}`, RESERVATION_SOURCE_LABEL[booking.source]]} />
      {booking.specialRequests === null ? null : (
        <Line parts={[`Requests: ${booking.specialRequests}`]} />
      )}
      {booking.guestRequests.length === 0 ? null : (
        <Line parts={[`Asked for: ${booking.guestRequests.map(requestLabel).join(', ')}`]} />
      )}
      {booking.hostNote === null ? null : <Line muted parts={[`Note: ${booking.hostNote}`]} />}
      {visits + noShows + lateCancels === 0 ? null : (
        <Line
          muted
          parts={[
            `Here before: ${counted(visits, 'visit', 'visits')}`,
            counted(noShows, 'no-show', 'no-shows'),
            counted(lateCancels, 'late cancellation', 'late cancellations'),
          ]}
        />
      )}
      {booking.feeDueMinor > 0 && booking.feeCurrency !== null ? (
        <Line
          parts={[
            `${formatMoney(booking.feeDueMinor, booking.feeCurrency)} recorded under your policy. JEIGER does not charge it.`,
          ]}
        />
      ) : null}
      {booking.guestPhone === null ? null : (
        <CallButton
          phone={booking.guestPhone}
          name={guest}
          testID={`reservation-${booking.id}-call`}
        />
      )}
      <HostActions
        offered={offered}
        actions={RESERVATION_ACTION}
        about={guest}
        busy={busy}
        disabled={disabled}
        onAct={onAct}
        testID={`reservation-${booking.id}`}
      />
    </BookingCard>
  );
}

/** The time, moved each minute while the screen is open: a no-show falls due without a press. */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useFocusEffect(
    useCallback(() => {
      setNow(new Date());
      const timer = setInterval(() => setNow(new Date()), 60_000);
      return () => clearInterval(timer);
    }, []),
  );
  return now;
}
