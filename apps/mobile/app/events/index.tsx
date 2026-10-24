/**
 * My events — `/events` (`EVT-7`, feature map §11 "personal calendar").
 *
 * Four lists (`GET /me/events?list=`) and a month grid over whichever one is
 * showing. The lists are the server's: `attending` is assembled from the
 * `EventAttendanceRegistry` each contributing module registers with, so what a
 * phone shows is what the web shows and neither had to know that an RSVP and a
 * participant row are different tables.
 *
 * ## A day is a day where the event is
 *
 * `eventsByDay` (contracts) buckets by the event's own IANA zone, so a 23:30
 * start in Los Angeles sits on that day there whatever UTC says — and the grid
 * a traveller sees does not shuffle when they land. The same function fills the
 * web's calendar.
 */

import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  eventsByDay,
  formatEventWhen,
  monthGrid,
  shiftMonth,
  type EventCalendarList,
  type PublicEvent,
} from '@jeiger/contracts';
import { Badge, Button, Card, GlassSurface, Tabs, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { myEvents } from '@/lib/api/events';

const LISTS: readonly { id: EventCalendarList; label: string }[] = [
  { id: 'attending', label: 'Going' },
  { id: 'hosting', label: 'Hosting' },
  { id: 'saved', label: 'Saved' },
  { id: 'past', label: 'Past' },
];

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;

export default function MyEventsScreen() {
  const theme = useTheme();
  const [list, setList] = useState<EventCalendarList>('attending');
  const [items, setItems] = useState<readonly PublicEvent[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
  });

  const read = useCallback(async (): Promise<void> => {
    try {
      const page = await myEvents(list);
      setItems(page.items);
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setLoaded(true);
    }
  }, [list]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const byDay = eventsByDay(items);
  const weeks = monthGrid(month.year, month.month);
  // Built from the ISO string rather than `Date.UTC`, which the React compiler
  // reads as a call to a component because of its capital letter.
  const heading = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${String(month.year)}-${String(month.month).padStart(2, '0')}-01T00:00:00Z`));

  return (
    <Screen scroll insetBottom testID="my-events-screen">
      <ScreenHeader
        title="My events"
        subtitle="What you are going to, and what you run"
        right={
          <Button size="sm" onPress={() => router.push('/events/new')} testID="my-events-new">
            New
          </Button>
        }
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {/*
         * The wallet (P86c). Here because a ticket is for an event and this is
         * the account's event hub — a screen reachable from nowhere is a
         * screen nobody has, and the only other ways in are a push and the
         * order that was just bought.
         */}
        <Button
          variant="secondary"
          size="sm"
          onPress={() => router.push('/tickets')}
          testID="my-events-tickets"
        >
          Your tickets
        </Button>
        {/* TASK-103c · `RSVP-5` — what this account has given, beside what it has bought. */}
        <Button
          variant="secondary"
          size="sm"
          onPress={() => router.push('/donations')}
          testID="my-events-donations"
        >
          My donations
        </Button>

        <Tabs<EventCalendarList>
          label="Which events"
          variant="segmented"
          items={LISTS}
          value={list}
          onChange={(next) => {
            setList(next);
            setLoaded(false);
          }}
          testID="my-events-tabs"
        />

        {/* The grid is a view of the list above it, not a second fetch: a month
            with nothing in it is a month this list has nothing in, which is the
            honest answer and costs no round trip. */}
        <GlassSurface testID="my-events-calendar">
          <View style={{ gap: theme.space[2] }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <Button
                variant="ghost"
                size="sm"
                onPress={() => setMonth(shiftMonth(month.year, month.month, -1))}
                accessibilityLabel="Previous month"
                testID="calendar-prev"
              >
                ‹
              </Button>
              <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>{heading}</Text>
              <Button
                variant="ghost"
                size="sm"
                onPress={() => setMonth(shiftMonth(month.year, month.month, 1))}
                accessibilityLabel="Next month"
                testID="calendar-next"
              >
                ›
              </Button>
            </View>

            <View style={{ flexDirection: 'row' }}>
              {WEEKDAYS.map((day, index) => (
                <Text
                  key={`${day}-${String(index)}`}
                  style={{
                    ...theme.type.caption,
                    color: theme.colors.foregroundSubtle,
                    flex: 1,
                    textAlign: 'center',
                  }}
                >
                  {day}
                </Text>
              ))}
            </View>

            {weeks.map((week) => (
              <View key={week.join('|')} style={{ flexDirection: 'row' }}>
                {week.map((day, index) => (
                  <Day
                    key={day ?? `pad-${String(index)}`}
                    day={day}
                    count={day === null ? 0 : (byDay.get(day)?.length ?? 0)}
                  />
                ))}
              </View>
            ))}
          </View>
        </GlassSurface>

        {!loaded ? (
          <Loading />
        ) : failure !== null ? (
          <ErrorState message={failure} onRetry={() => void read()} />
        ) : items.length === 0 ? (
          <EmptyState
            icon="calendar"
            title="Nothing here yet"
            message={
              list === 'hosting'
                ? 'Events you create show up here.'
                : 'Events you are going to show up here.'
            }
            action={
              <Button size="sm" onPress={() => router.push('/events/new')}>
                Create an event
              </Button>
            }
          />
        ) : (
          items.map((event) => (
            <Pressable
              key={event.id}
              accessibilityRole="button"
              onPress={() => router.push(`/events/${encodeURIComponent(event.id)}`)}
              testID={`event-row-${event.id}`}
            >
              <Card variant="glass">
                <View style={{ gap: theme.space[1] }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
                    <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground, flex: 1 }}>
                      {event.title ?? 'Untitled event'}
                    </Text>
                    {event.cancelledAt === null ? null : (
                      <Badge tone="danger" size="sm">
                        Cancelled
                      </Badge>
                    )}
                  </View>
                  <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                    {formatEventWhen(event, 'en-GB') ?? 'No time set yet'}
                  </Text>
                </View>
              </Card>
            </Pressable>
          ))
        )}
      </View>
    </Screen>
  );
}

function Day({ day, count }: { day: string | null; count: number }) {
  const theme = useTheme();

  if (day === null) return <View style={{ flex: 1, paddingVertical: theme.space[2] }} />;

  return (
    <View style={{ flex: 1, alignItems: 'center', paddingVertical: theme.space[2] }}>
      <Text
        style={{
          ...theme.type.caption,
          color: count > 0 ? theme.colors.foreground : theme.colors.foregroundSubtle,
        }}
      >
        {String(Number(day.slice(8)))}
      </Text>
      <View
        style={{
          width: 4,
          height: 4,
          borderRadius: theme.radius.pill,
          marginTop: 2,
          backgroundColor: count > 0 ? theme.colors.brand : 'transparent',
        }}
      />
    </View>
  );
}
