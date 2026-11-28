/**
 * Instant booking and the court payment on the phone — TASK-241h (`EVT-22`;
 * PRD §12 q1348, ADR-180 §3–5), the web's `VenueHoldPanel` and
 * `VenuePaymentPanel` in this app's shape.
 *
 * - Where the venue offers instant booking, the organizer ticks free courts (or
 *   none, for the first free ones) and holds them; the time left is drawn from
 *   the clock captured when the section read the API, not `Date.now()` in render.
 * - Where the venue prices its courts, what is owed is shown natively and the
 *   card is taken on the web page (`WebBrowser`), as every card on this app is
 *   (q474, q656, q688, q1045): it carries no Stripe SDK. Returning re-reads.
 * - Where it cannot, the web's sentence for the reason, word for word.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View, type TextStyle } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { useFocusEffect } from 'expo-router';
import type { VenueFacilityPayment, VenueHoldOptions, VenueSlotQuote } from '@jeiger/contracts';
import { Button, formatMoney, Tag, useTheme } from '@jeiger/ui-native';

import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import * as events from '@/lib/api/events';
import { siteBaseUrl } from '@/lib/env';
import { holdTimeLeft, VENUE_HOLD_REFUSAL_TEXT, venueSlotPriceLines } from '@/lib/venue-details';

interface Read {
  readonly hold: VenueHoldOptions | null;
  readonly payment: VenueFacilityPayment | null;
  /** The instant the section read the API, for the time left. */
  readonly at: number;
}

/** TASK-243p: the slot's price as the API priced it — one line per fact. */
function SlotPrice({
  price,
  style,
}: {
  readonly price: VenueSlotQuote;
  readonly style: TextStyle;
}): React.JSX.Element {
  return (
    <View testID="venue-slot-price">
      {venueSlotPriceLines(price, (minor) => formatMoney(minor, price.currency)).map((line) => (
        <Text key={line} style={style}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** The web page that takes the card for the courts. */
export function venuePaymentUrl(eventId: string): string {
  return `${siteBaseUrl().replace(/\/+$/u, '')}/events/${encodeURIComponent(eventId)}/edit`;
}

export function VenueHoldSection({
  eventId,
  instantOn,
  paymentsOn,
  locked,
}: {
  readonly eventId: string;
  readonly instantOn: boolean;
  readonly paymentsOn: boolean;
  readonly locked: boolean;
}): React.JSX.Element | null {
  const theme = useTheme();
  const [read, setRead] = useState<Read | null>(null);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<Read> => {
    const [hold, payment] = await Promise.all([
      instantOn ? events.venueHold(eventId) : Promise.resolve(null),
      paymentsOn ? events.venuePayment(eventId) : Promise.resolve(null),
    ]);
    return { hold, payment, at: Date.now() };
  }, [eventId, instantOn, paymentsOn]);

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

  // Back from the browser checkout: read again, so a paid court shows as paid.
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

  const act = async (run: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setFailure(null);
    try {
      await run();
      setRead(await load());
      setChosen([]);
    } catch (caught) {
      const reason =
        caught instanceof ApiError
          ? (caught.envelope.details as { reason?: unknown } | undefined)?.reason
          : undefined;
      setFailure(
        typeof reason === 'string' && reason in VENUE_HOLD_REFUSAL_TEXT
          ? VENUE_HOLD_REFUSAL_TEXT[reason as keyof typeof VENUE_HOLD_REFUSAL_TEXT]
          : describeError(caught),
      );
    } finally {
      setBusy(false);
    }
  };

  if (read === null) return null;
  const { hold, payment, at } = read;
  const showHold = hold !== null && hold.refusal !== 'off' && hold.refusal !== 'no_venue';
  const owes = payment?.status === 'due' || payment?.status === 'paid';
  if (!showHold && !owes) return null;

  const muted = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const live =
    hold?.hold !== null && hold?.hold !== undefined && Date.parse(hold.hold.expiresAt) > at;
  const labelOf = new Map((hold?.freeUnits ?? []).map((unit) => [unit.id, unit.label]));

  return (
    <View style={{ gap: theme.space[3] }} testID="venue-hold-section">
      {!showHold || hold === null ? null : (
        <View style={{ gap: theme.space[2] }}>
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.label, color: theme.colors.foreground }}
          >
            Instant booking
          </Text>
          {live && hold.hold !== null ? (
            <>
              <Text
                style={{ ...theme.type.body, color: theme.colors.foreground }}
                testID="venue-hold-held"
              >
                {`Held: ${
                  hold.tee?.held == null
                    ? hold.hold.unitIds.map((id) => labelOf.get(id) ?? 'a court').join(', ')
                    : `${String(hold.tee.held.places)} place${hold.tee.held.places === 1 ? '' : 's'} at the tee time${hold.tee.held.exclusive ? ', the whole tee time' : ''}`
                }. ${holdTimeLeft(hold.hold.expiresAt, at)} left when you opened this.`}
              </Text>
              {hold.price === undefined ? null : <SlotPrice price={hold.price} style={muted} />}
              <Text style={muted}>
                Send the invitations before the hold runs out to confirm it. If it runs out, the
                venue is asked as usual.
              </Text>
              {locked ? null : (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onPress={() => void act(async () => events.releaseVenueHold(eventId))}
                  testID="venue-hold-release"
                >
                  Give the hold back
                </Button>
              )}
            </>
          ) : hold.available ? (
            <>
              <Text style={muted}>
                {hold.tee === undefined
                  ? `This venue takes instant bookings. Hold ${String(hold.unitsRequested)} court${hold.unitsRequested === 1 ? '' : 's'} for ${String(hold.holdMinutes)} minutes; sending the invitations confirms them.`
                  : `This course takes instant bookings. Hold ${String(hold.unitsRequested)} place${hold.unitsRequested === 1 ? '' : 's'} at your tee time for ${String(hold.holdMinutes)} minutes; sending the invitations confirms them.`}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                {hold.freeUnits.map((unit) => (
                  <Tag
                    key={unit.id}
                    size="sm"
                    selected={chosen.includes(unit.id)}
                    onToggle={(on) =>
                      setChosen((previous) =>
                        on ? [...previous, unit.id] : previous.filter((id) => id !== unit.id),
                      )
                    }
                    accessibilityLabel={`Hold ${unit.label}`}
                    testID={`venue-hold-unit-${unit.id}`}
                  >
                    {unit.label}
                  </Tag>
                ))}
              </View>
              {hold.price === undefined ? null : <SlotPrice price={hold.price} style={muted} />}
              <Text style={muted}>Tick none to take the first free ones.</Text>
              {locked ? null : (
                <Button
                  disabled={busy}
                  onPress={() => void act(async () => events.holdVenue(eventId, chosen))}
                  testID="venue-hold-submit"
                >
                  {hold.unitsRequested === 1 ? 'Hold the court' : 'Hold the courts'}
                </Button>
              )}
            </>
          ) : hold.refusal === null ? null : (
            <>
              <Text style={muted} testID="venue-hold-refusal">
                {VENUE_HOLD_REFUSAL_TEXT[hold.refusal]}
              </Text>
              {hold.refusal === 'external' && hold.externalBookingUrl !== undefined ? (
                // TASK-243g: the venue books this on its own site; nothing is held here.
                <Button
                  variant="secondary"
                  onPress={() => {
                    const url = hold.externalBookingUrl;
                    if (url !== undefined) void WebBrowser.openBrowserAsync(url);
                  }}
                  testID="venue-hold-external"
                >
                  Book on the venue’s site
                </Button>
              ) : null}
            </>
          )}
        </View>
      )}

      {!owes || payment === null ? null : (
        <View style={{ gap: theme.space[2] }} testID="venue-payment">
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.label, color: theme.colors.foreground }}
          >
            Pay the venue
          </Text>
          {payment.status === 'paid' ? (
            <Text
              style={{ ...theme.type.body, color: theme.colors.foreground }}
              testID="venue-payment-paid"
            >
              {`Courts paid: ${formatMoney(payment.amountMinor, payment.currency)}.`}
            </Text>
          ) : (
            <>
              <Text
                style={{ ...theme.type.body, color: theme.colors.foreground }}
                testID="venue-payment-amount"
              >
                {payment.basis === 'quote'
                  ? `${formatMoney(payment.amountMinor, payment.currency)} now: the deposit on the venue’s quote of ${formatMoney(payment.quoteTotalMinor ?? payment.amountMinor, payment.currency)}.`
                  : payment.basis === 'player'
                    ? `${formatMoney(payment.amountMinor, payment.currency)} for the round: ${String(payment.units)} player${payment.units === 1 ? '' : 's'} × ${formatMoney(payment.unitPriceMinor, payment.currency)} each.`
                    : payment.basis === 'dynamic'
                      ? `${formatMoney(payment.amountMinor, payment.currency)} for the courts: ${String(payment.units)} × ${String(payment.durationMin / 60)} h, priced for this time of day and demand when you held them.`
                      : `${formatMoney(payment.amountMinor, payment.currency)} for the courts: ${String(payment.units)} × ${String(payment.durationMin / 60)} h × ${formatMoney(payment.unitPriceMinor, payment.currency)} an hour.`}
              </Text>
              {(payment.lines ?? []).map((line) => (
                <Text key={line.name} style={muted} testID="venue-payment-line">
                  {`${String(line.quantity)}${line.charge === 'per_person' ? (line.quantity === 1 ? ' person' : ' people') : ''} × ${line.name} at ${formatMoney(line.unitPriceMinor, payment.currency)}: ${formatMoney(line.amountMinor, payment.currency)}`}
                </Text>
              ))}
              <Text style={muted}>
                This venue charges for its courts up front. The invitations go once it is paid, and
                the cost share then repays you.
              </Text>
              <Button
                onPress={() => void WebBrowser.openBrowserAsync(venuePaymentUrl(eventId))}
                testID="venue-payment-open"
              >
                {`Pay ${formatMoney(payment.amountMinor, payment.currency)} on the web`}
              </Button>
            </>
          )}
        </View>
      )}

      {failure === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {failure}
        </Text>
      )}
    </View>
  );
}
