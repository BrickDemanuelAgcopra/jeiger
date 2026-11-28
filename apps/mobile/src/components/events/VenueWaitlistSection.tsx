/**
 * The lane waitlist on the phone — TASK-243n (`RST-6`; PRD §12 q1460–q1464),
 * the web's `VenueWaitlistCard` in this app's shape.
 *
 * When no lanes are free for the event's slot the organizer may join the
 * venue's line; its place is shown. When lanes free they are held for the head
 * of the line for the claim window: Claim keeps them (they become the event's
 * hold, which sending confirms), Let them go passes them on. The time left is
 * drawn from the clock captured when the section read the API. A refusal is the
 * web's sentence for its reason, word for word.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type {
  VenueWaitlistClaimRefusal,
  VenueWaitlistJoinRefusal,
  VenueWaitlistView,
} from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import * as events from '@/lib/api/events';
import { holdTimeLeft } from '@/lib/venue-details';

/** The web's sentences (`events.venueWaitlist.refusal`), word for word. */
export const VENUE_WAITLIST_REFUSAL_TEXT: Readonly<
  Record<VenueWaitlistJoinRefusal | VenueWaitlistClaimRefusal, string>
> = {
  off: 'The waitlist is not open here yet.',
  available: 'A lane is free for this slot now: hold it above instead of waiting.',
  not_waitable:
    'This slot cannot be waited for: the venue does not hold its lanes instantly for this event.',
  already_waiting: 'Your event is already in line for this slot.',
  no_offer: 'There is no offer to claim: it was claimed, given back or passed to the next in line.',
};

interface Read {
  readonly view: VenueWaitlistView | null;
  /** The instant the section read the API, for the time left. */
  readonly at: number;
}

export function VenueWaitlistSection({
  eventId,
  locked,
}: {
  readonly eventId: string;
  readonly locked: boolean;
}): React.JSX.Element | null {
  const theme = useTheme();
  const [read, setRead] = useState<Read | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (): Promise<Read> => ({ view: await events.venueWaitlist(eventId), at: Date.now() }),
    [eventId],
  );

  useEffect(() => {
    let live = true;
    const start = async (): Promise<void> => {
      try {
        const next = await load();
        if (live) setRead(next);
      } catch (caught) {
        if (live) setFailure(describeError(caught));
      }
    };
    void start();
    return () => {
      live = false;
    };
  }, [load]);

  // Back on the screen (a push opened it, or the hold section changed): read again.
  useFocusEffect(
    useCallback(() => {
      let live = true;
      const again = async (): Promise<void> => {
        try {
          const next = await load();
          if (live) setRead(next);
        } catch {
          // The first read reported its failure; a re-read that fails keeps what is drawn.
        }
      };
      void again();
      return () => {
        live = false;
      };
    }, [load]),
  );

  const act = async (move: 'join' | 'leave' | 'claim'): Promise<void> => {
    setBusy(true);
    setFailure(null);
    try {
      const view = await events.changeVenueWaitlist(eventId, move);
      setRead({ view, at: Date.now() });
    } catch (caught) {
      const reason =
        caught instanceof ApiError
          ? (caught.envelope.details as { reason?: unknown } | undefined)?.reason
          : undefined;
      setFailure(
        typeof reason === 'string' && reason in VENUE_WAITLIST_REFUSAL_TEXT
          ? VENUE_WAITLIST_REFUSAL_TEXT[reason as keyof typeof VENUE_WAITLIST_REFUSAL_TEXT]
          : describeError(caught),
      );
    } finally {
      setBusy(false);
    }
  };

  const view = read?.view ?? null;
  const status = view?.entry?.status;
  const inLine = status === 'waiting' || status === 'offered';
  const shown =
    view !== null && (view.joinable || inLine || status === 'lapsed' || status === 'claimed');
  if (!shown && failure === null) return null;

  const muted = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.body, color: theme.colors.foreground };
  const entry = view?.entry ?? null;

  return (
    <View style={{ gap: theme.space[2] }} testID="venue-waitlist-section">
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foreground }}
      >
        Lane waitlist
      </Text>
      {status === 'waiting' && entry !== null ? (
        <Text style={body} testID="venue-waitlist-waiting">
          {`Your event is number ${String(entry.position ?? 1)} in line. When lanes free, they are held for you for ${String(view?.claimMinutes ?? 0)} minutes and you are told.`}
        </Text>
      ) : status === 'offered' && entry?.offerExpiresAt != null && read !== null ? (
        <Text style={body} testID="venue-waitlist-offered">
          {`Lanes came free and are held for you: ${holdTimeLeft(entry.offerExpiresAt, read.at)} left when you opened this. Claim them to keep them; otherwise they go to the next in line.`}
        </Text>
      ) : status === 'claimed' ? (
        <Text style={body} testID="venue-waitlist-claimed">
          You claimed the lanes: they are your event’s hold now. Send the event before the hold runs
          out.
        </Text>
      ) : status === 'lapsed' ? (
        <Text style={muted} testID="venue-waitlist-lapsed">
          Lanes were offered to your event but not claimed in time, so they went to the next in
          line.
        </Text>
      ) : null}
      {view?.joinable === true && !inLine ? (
        <Text style={muted}>
          {`No lanes are free for this slot. Wait for one: when lanes free, they are held for the first in line for ${String(view.claimMinutes)} minutes.`}
        </Text>
      ) : null}
      {failure === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
          testID="venue-waitlist-failure"
        >
          {failure}
        </Text>
      )}
      {locked ? null : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {status === 'offered' ? (
            <Button disabled={busy} onPress={() => void act('claim')} testID="venue-waitlist-claim">
              Claim the lanes
            </Button>
          ) : null}
          {inLine ? (
            <Button
              variant="ghost"
              disabled={busy}
              onPress={() => void act('leave')}
              testID="venue-waitlist-leave"
            >
              {status === 'offered' ? 'Let them go' : 'Leave the waitlist'}
            </Button>
          ) : null}
          {view?.joinable === true && !inLine ? (
            <Button disabled={busy} onPress={() => void act('join')} testID="venue-waitlist-join">
              Join the waitlist
            </Button>
          ) : null}
        </View>
      )}
    </View>
  );
}
