/**
 * TASK-251b (PRD §12 q1479): a party's or a friendly game's details on the
 * phone's event screen — what was answered, in the web summary's words.
 */

import { Text, View } from 'react-native';
import { sportFamilyOf, type EventOccasionWrite } from '@jeiger/contracts';
import { GlassSurface, formatMoney, useTheme } from '@jeiger/ui-native';

const PARTY_KIND: Readonly<Record<string, string>> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  graduation: 'Graduation',
  holiday: 'Holiday party',
  bachelor: 'Bachelor / bachelorette',
  shower: 'Baby or bridal shower',
  reunion: 'Reunion',
  work: 'Work party',
  dinner: 'Dinner party',
  just_because: 'Just because',
  other: 'Something else',
};
const PAYER: Readonly<Record<string, string>> = {
  host: 'The host',
  split: 'Split between guests',
  chip_in: 'Guests chip in',
};
const LEVEL: Readonly<Record<string, string>> = {
  any: 'All levels',
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
  competitive: 'Competitive',
};

/** Readable form of a snake_case catalogue key: `round_robin` → `Round robin`. */
const words = (key: string): string => {
  const text = key.replace(/_/gu, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export function linesOf(
  occasion: EventOccasionWrite,
  currency: string,
): readonly (readonly [string, string])[] {
  const lines: (readonly [string, string])[] = [];
  const add = (label: string, value: string | undefined): void => {
    if (value !== undefined) lines.push([label, value]);
  };
  if (occasion.occasion === 'party') {
    const d = occasion.details;
    add('Occasion', PARTY_KIND[d.partyKind]);
    add('Most guests', d.capacity === undefined ? undefined : String(d.capacity));
    add('Plus-ones per guest', String(d.plusOnesPerGuest));
    add('Dress code', d.dressCode);
    add('What to bring', d.bringList.length === 0 ? undefined : d.bringList.join(', '));
    add('Who pays', PAYER[d.payer]);
    add(
      'Chip-in per guest',
      d.chipInMinor === undefined ? undefined : formatMoney(d.chipInMinor, currency),
    );
    add('Note', d.note);
  } else {
    const d = occasion.details;
    add('Sport', d.sport === 'other' ? d.sportName : words(d.sport));
    add('Players', `${String(d.playersMin)} to ${String(d.playersMax)}`);
    add('Level', LEVEL[d.skill]);
    const family = sportFamilyOf(d.sport);
    if (family === 'racket' && d.racket !== undefined) {
      add('Format', words(d.racket.format));
      add('Courts', String(d.racket.courts));
    }
    if (d.competitive === true) add('Game', 'Competitive');
    if (family === 'bowling' && d.bowling !== undefined) {
      const b = d.bowling;
      add('Lanes', `${String(b.lanes)}, ${String(b.perLane)} a lane`);
      add('Format', words(b.format));
      add(
        'Booked',
        b.length === 'games' ? `${String(b.games ?? '')} games` : `${String(b.hours ?? '')} hours`,
      );
      add('Shoes', b.shoes ? 'Included' : 'Bring your own');
    }
    if (family === 'team' && d.team !== undefined) add('Team size', d.team.sides);
    if (family === 'golf' && d.golf !== undefined) {
      add('Holes', String(d.golf.holes));
      add('Format', words(d.golf.format));
      add('Tee times', `${String(d.golf.teeTimes)}, ${String(d.golf.groupSize)} per group`);
    }
    add(
      'Cost per player',
      d.costPerPlayerMinor === undefined ? undefined : formatMoney(d.costPerPlayerMinor, currency),
    );
    add('What to bring', d.bring);
    add('Note', d.note);
  }
  return lines;
}

export function OccasionDetails({
  occasion,
  currency,
}: {
  readonly occasion: EventOccasionWrite;
  readonly currency: string;
}) {
  const theme = useTheme();
  return (
    <GlassSurface testID="event-occasion">
      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
          {occasion.occasion === 'party' ? 'Party details' : 'Game details'}
        </Text>
        {linesOf(occasion, currency).map(([label, value]) => (
          <Text key={label} style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            <Text style={{ color: theme.colors.foregroundMuted }}>{label}: </Text>
            {value}
          </Text>
        ))}
      </View>
    </GlassSurface>
  );
}
