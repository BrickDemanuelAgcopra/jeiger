/**
 * Extend the session on the phone — TASK-243r (`RST-6`; the organizer's half of
 * TASK-243o), the web's `VenueExtensionsCard` in this app's shape.
 *
 * The extensions the event's venue booking already has (how many minutes, who
 * pressed it, the new end, what the extra time added to the court payment or
 * left owed) and — while the booking is accepted and has not ended, by the
 * clock captured when the section read the API — a box for the minutes and
 * Extend. The API decides whether the same lanes or courts are free for the
 * extra time, turnaround included; a refusal is the web's sentence for its
 * reason, word for word.
 *
 * Nothing renders when the booking cannot be extended and never was.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  VENUE_EXTENSION_MINUTES_MAX,
  VENUE_EXTENSION_MINUTES_MIN,
  VENUE_EXTENSION_MINUTES_STEP,
  VenueBookingExtendWriteSchema,
  type VenueBookingExtension,
  type VenueExtensionParty,
  type VenueExtensionPayment,
  type VenueExtensionRefusal,
} from '@jeiger/contracts';
import { Button, Input, formatMoney, useTheme } from '@jeiger/ui-native';

import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import * as events from '@/lib/api/events';

/** The web's sentences (`events.venueExtensions.refusal`), word for word. */
export const VENUE_EXTENSION_REFUSAL_TEXT: Readonly<Record<VenueExtensionRefusal, string>> = {
  off: 'Session extensions are not available yet.',
  not_extendable:
    'This booking cannot be extended: only an accepted lane or court booking can, not a tee time.',
  ended: 'This booking has already ended.',
  no_units: 'This booking holds no lanes or courts, so there is nothing to extend.',
  unit_taken:
    'Another booking needs one of these lanes or courts within the extra time (turnaround included). Try fewer minutes.',
  extra_unavailable:
    'An extra taken with this booking (shoes, a cart) is not free for the extra time.',
};

const BY: Readonly<Record<VenueExtensionParty, string>> = {
  organizer: 'you',
  venue: 'the venue',
};

const PAYMENT: Readonly<Record<VenueExtensionPayment, (amount: string) => string>> = {
  added: (amount) => `${amount} added to the court payment still due.`,
  owed: (amount) =>
    `${amount} owed for the extra time: the court was already paid, so pay it at the venue.`,
  none: () => 'Nothing more is owed.',
};

const MINUTES_ERROR = `Write ${String(VENUE_EXTENSION_MINUTES_MIN)} to ${String(VENUE_EXTENSION_MINUTES_MAX)} minutes, in steps of ${String(VENUE_EXTENSION_MINUTES_STEP)}.`;

/** A new end on the device's own clock. */
function clock(iso: string): string {
  return new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
}

interface Read {
  readonly extensions: readonly VenueBookingExtension[];
  /** Accepted and not ended, at the instant the section read the API. */
  readonly open: boolean;
}

export function VenueExtensionsSection({
  eventId,
}: {
  readonly eventId: string;
}): React.JSX.Element | null {
  const theme = useTheme();
  const [read, setRead] = useState<Read | null>(null);
  const [minutes, setMinutes] = useState('30');
  const [minutesError, setMinutesError] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const [extended, setExtended] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<Read> => {
    const [booking, extensions] = await Promise.all([
      events.venueBooking(eventId),
      events.venueExtensions(eventId),
    ]);
    return {
      extensions: extensions ?? [],
      open:
        booking !== null &&
        booking.status === 'accepted' &&
        Date.parse(booking.slotEnd) > Date.now(),
    };
  }, [eventId]);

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

  // Back on the screen (the venue may have extended it meanwhile): read again.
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

  const extend = async (): Promise<void> => {
    setFailure(null);
    setExtended(false);
    const parsed = VenueBookingExtendWriteSchema.safeParse({
      minutes: minutes.trim().length === 0 ? Number.NaN : Number(minutes.trim()),
    });
    if (!parsed.success) {
      setMinutesError(MINUTES_ERROR);
      return;
    }
    setMinutesError(undefined);
    setBusy(true);
    try {
      await events.extendVenueSession(eventId, parsed.data.minutes);
      setExtended(true);
      try {
        setRead(await load());
      } catch {
        // The extension stands; the list catches up on the next read.
      }
    } catch (caught) {
      const reason =
        caught instanceof ApiError
          ? (caught.envelope.details as { reason?: unknown } | undefined)?.reason
          : undefined;
      setFailure(
        typeof reason === 'string' && reason in VENUE_EXTENSION_REFUSAL_TEXT
          ? VENUE_EXTENSION_REFUSAL_TEXT[reason as VenueExtensionRefusal]
          : describeError(caught),
      );
    } finally {
      setBusy(false);
    }
  };

  const shown = read !== null && (read.open || read.extensions.length > 0);
  if (!shown && failure === null) return null;

  const muted = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.body, color: theme.colors.foreground };

  return (
    <View style={{ gap: theme.space[2] }} testID="venue-extensions-section">
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foreground }}
      >
        Extend the session
      </Text>
      <Text style={muted}>
        Give your accepted lane or court booking more time. It is extended only when the same lanes
        or courts are free for the extra time, turnaround included; no other booking is moved.
      </Text>
      {read === null ? null : read.extensions.length === 0 ? (
        <Text style={muted}>This booking has not been extended.</Text>
      ) : (
        <View style={{ gap: theme.space[1] }} testID="venue-extensions-list">
          {read.extensions.map((extension) => (
            <View key={extension.id}>
              <Text style={body} testID={`venue-extension-${extension.id}`}>
                {`${String(extension.minutes)} more minutes, by ${BY[extension.by]}: now ends ${clock(extension.newEnd)}.`}
              </Text>
              {extension.amountMinor === null || extension.currency === null ? null : (
                <Text style={muted} testID={`venue-extension-payment-${extension.id}`}>
                  {PAYMENT[extension.payment](
                    formatMoney(extension.amountMinor, extension.currency, 'en'),
                  )}
                </Text>
              )}
            </View>
          ))}
        </View>
      )}
      {read?.open === true ? (
        <View style={{ gap: theme.space[2] }}>
          <Input
            label="Extra minutes"
            value={minutes}
            onChangeText={setMinutes}
            keyboardType="number-pad"
            mono
            hint={`${String(VENUE_EXTENSION_MINUTES_MIN)} to ${String(VENUE_EXTENSION_MINUTES_MAX)} minutes, in steps of ${String(VENUE_EXTENSION_MINUTES_STEP)}. A priced court owes the extra time.`}
            {...(minutesError === undefined ? {} : { error: minutesError })}
            testID="venue-extension-minutes"
          />
          <Button disabled={busy} onPress={() => void extend()} testID="venue-extension-extend">
            Extend
          </Button>
        </View>
      ) : read === null ? null : (
        <Text style={muted}>Only an accepted booking that has not ended can be extended.</Text>
      )}
      {extended ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.success }}>Extended.</Text>
      ) : null}
      {failure === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
          testID="venue-extension-failure"
        >
          {failure}
        </Text>
      )}
    </View>
  );
}
