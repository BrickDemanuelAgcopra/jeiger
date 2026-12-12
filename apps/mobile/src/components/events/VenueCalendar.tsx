/**
 * The Game screen's court calendar — TASK-290 (`EVT-25`; PRD §12 q1493,
 * q1498), the web's `VenueAvailabilityCalendar` on the phone.
 *
 * A week of days, each marked open, limited, fully booked, closed or not
 * bookable for the chosen length; a chosen day lists its start times, and at
 * each start the free courts (with their price for the slot when the offer is
 * priced) to tap, and a court the venue keeps for itself says why. Several
 * courts at one start make one pick. Starts after midnight sit below a
 * "Next day" line. The week moves as far as the venue's booking window.
 *
 * Any failure (the flag off, the type not offered) draws nothing: the date is
 * then set on the next screen, as before.
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import {
  addCalendarDays,
  type CalendarDate,
  type VenueCalendarAvailability,
} from '@jeiger/contracts';
import { Button, formatMoney, Tag, useTheme } from '@jeiger/ui-native';

import { venueAvailability } from '@/lib/api/discovery';
import {
  CALENDAR_BLOCK_WORDS,
  CALENDAR_DAY_WORDS,
  CALENDAR_WEEK_DAYS,
  calendarDayLabel,
  calendarDayRows,
  calendarTime,
  calendarToday,
  laterWeekAllowed,
  nextCalendarPick,
  unitDetailsLine,
  type VenueCalendarPick,
} from '@/lib/venue-calendar';

interface Read {
  /** What the read answers for, so an answer to an older week is never drawn. */
  readonly key: string;
  readonly calendar: VenueCalendarAvailability | null;
}

export function VenueCalendar({
  businessId,
  venueTypeKey,
  durationMin,
  selected,
  onPick,
}: {
  readonly businessId: string;
  readonly venueTypeKey: string;
  readonly durationMin: number;
  readonly selected: VenueCalendarPick | null;
  /** The pick and the venue's zone; `null` when the last court is tapped off. */
  readonly onPick: (pick: VenueCalendarPick | null, timezone: string) => void;
}): React.JSX.Element | null {
  const theme = useTheme();
  // `null`: this week starts today at the venue, known once the first read answers.
  const [from, setFrom] = useState<CalendarDate | null>(null);
  const [day, setDay] = useState<CalendarDate | null>(null);
  const [read, setRead] = useState<Read | null>(null);
  const key = `${businessId}|${venueTypeKey}|${String(durationMin)}|${from ?? 'today'}`;

  useEffect(() => {
    let live = true;
    const start = async (): Promise<void> => {
      // The first read names the venue's zone; until then "today" is the device's UTC date.
      const first = from ?? new Date().toISOString().slice(0, 10);
      const calendar = await venueAvailability(businessId, {
        venueTypeKey,
        from: first,
        days: CALENDAR_WEEK_DAYS,
        durationMin,
        units: 1,
      }).catch(() => null);
      if (live) setRead({ key, calendar });
    };
    void start();
    return () => {
      live = false;
    };
  }, [businessId, venueTypeKey, durationMin, from, key]);

  const calendar = read?.key === key ? read.calendar : (read?.calendar ?? null);
  if (calendar === null) return null;

  const muted = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const today = calendarToday(calendar.timezone, new Date());
  const weekStart = calendar.days[0]?.date ?? today;
  const shown = calendar.days.find((entry) => entry.date === day) ?? null;
  const labelOf = new Map(calendar.units.map((unit) => [unit.id, unit.label]));
  const noun = calendar.unitNoun;

  return (
    <View style={{ gap: theme.space[2] }} testID="venue-calendar">
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foreground }}
      >
        {`When the ${noun}s are free`}
      </Text>
      <Text style={muted}>{`Times at the venue (${calendar.timezone}).`}</Text>
      {!calendar.hoursStated ? (
        <Text style={muted} testID="venue-calendar-no-hours">
          This venue has not set its hours yet, so pick a date and time on the next screen and the
          venue will confirm.
        </Text>
      ) : (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            {calendar.days.map((entry) => (
              <Tag
                key={entry.date}
                size="sm"
                selected={entry.date === day}
                onToggle={(on) => setDay(on ? entry.date : null)}
                accessibilityLabel={`${calendarDayLabel(entry.date)}: ${CALENDAR_DAY_WORDS[entry.state]}, ${String(entry.freeStarts)} start time${entry.freeStarts === 1 ? '' : 's'} free`}
                testID={`venue-calendar-day-${entry.date}`}
              >
                {`${calendarDayLabel(entry.date)} · ${CALENDAR_DAY_WORDS[entry.state]}`}
              </Tag>
            ))}
          </View>
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <Button
              variant="ghost"
              size="sm"
              disabled={weekStart <= today}
              onPress={() => {
                const earlier = addCalendarDays(weekStart, -CALENDAR_WEEK_DAYS);
                setFrom(earlier < today ? today : earlier);
                setDay(null);
              }}
              testID="venue-calendar-earlier"
            >
              ← Earlier
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!laterWeekAllowed(weekStart, today, calendar.maxAdvanceDays)}
              onPress={() => {
                setFrom(addCalendarDays(weekStart, CALENDAR_WEEK_DAYS));
                setDay(null);
              }}
              testID="venue-calendar-later"
            >
              Later →
            </Button>
          </View>
          {calendar.maxAdvanceDays == null ? null : (
            <Text style={muted}>
              {`This venue takes bookings up to ${String(calendar.maxAdvanceDays)} day${calendar.maxAdvanceDays === 1 ? '' : 's'} ahead.`}
            </Text>
          )}
          {shown === null ? (
            <Text style={muted}>{`Pick a day to see each ${noun}'s start times.`}</Text>
          ) : (
            <View style={{ gap: theme.space[2] }} testID="venue-calendar-starts">
              {calendarDayRows(
                shown.date,
                (shown.slots ?? []).filter((slot) => slot.state !== 'unavailable'),
                calendar.timezone,
              ).map((row) =>
                row.kind === 'nextDay' ? (
                  <Text key={`next-${row.date}`} style={muted} testID="venue-calendar-next-day">
                    {`Next day · ${calendarDayLabel(row.date)}`}
                  </Text>
                ) : (
                  <View key={row.slot.start} style={{ gap: theme.space[1] }}>
                    <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                      {calendarTime(calendar.timezone, row.slot.start)}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                      {row.slot.freeUnitIds.map((unitId) => {
                        const label = labelOf.get(unitId) ?? `A ${noun}`;
                        const price = row.slot.unitPrices?.[unitId];
                        const priced =
                          price === undefined || calendar.currency === undefined
                            ? ''
                            : ` · ${formatMoney(price, calendar.currency)}`;
                        const time = calendarTime(calendar.timezone, row.slot.start);
                        return (
                          <Tag
                            key={unitId}
                            size="sm"
                            selected={
                              selected?.start === row.slot.start &&
                              selected.unitIds.includes(unitId)
                            }
                            onToggle={() =>
                              onPick(
                                nextCalendarPick(selected, row.slot.start, unitId),
                                calendar.timezone,
                              )
                            }
                            accessibilityLabel={`${label} at ${time}: free${priced} — choose it`}
                            testID={`venue-calendar-cell-${row.slot.start}-${unitId}`}
                          >
                            {`${label}${priced}`}
                          </Tag>
                        );
                      })}
                    </View>
                    {(row.slot.blocks ?? []).map((block) => (
                      <Text key={block.unitId} style={muted}>
                        {`${labelOf.get(block.unitId) ?? `A ${noun}`}: ${CALENDAR_BLOCK_WORDS[block.kind]}`}
                      </Text>
                    ))}
                  </View>
                ),
              )}
              {(shown.slots ?? []).every((slot) => slot.state === 'unavailable') ? (
                <Text style={muted}>No start times that day.</Text>
              ) : null}
            </View>
          )}
          {calendar.units.some((unit) => unitDetailsLine(unit.details) !== undefined) ? (
            <View style={{ gap: theme.space[1] }} testID="venue-calendar-units">
              {calendar.units.map((unit) => {
                const line = unitDetailsLine(unit.details);
                return line === undefined ? null : (
                  <Text key={unit.id} style={muted}>{`${unit.label}: ${line}`}</Text>
                );
              })}
            </View>
          ) : null}
          {selected === null ? (
            <Text style={muted}>{`Tap more ${noun}s at the same time to book them together.`}</Text>
          ) : (
            <Text
              style={{ ...theme.type.caption, color: theme.colors.success }}
              testID="venue-calendar-picked"
            >
              {`Date and time set from the calendar, with ${String(selected.unitIds.length)} ${noun}${selected.unitIds.length === 1 ? '' : 's'}. The next step holds exactly those.`}
            </Text>
          )}
        </>
      )}
    </View>
  );
}
