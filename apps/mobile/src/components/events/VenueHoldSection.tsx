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
 * - TASK-290 (q1498): the venue's court rules are listed with one switch to
 *   agree before holding (a venue stating rules refuses a hold without it), a
 *   promo code box while the venue takes codes, and the booking reference and
 *   the code applied once held; the courts the Game screen's calendar picked
 *   start ticked.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View, type TextStyle } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { useFocusEffect } from 'expo-router';
import type { VenueFacilityPayment, VenueHoldOptions, VenueSlotQuote } from '@jeiger/contracts';
import { Button, formatMoney, Input, Switch, Tag, useTheme } from '@jeiger/ui-native';

import { useClickOut } from '@/lib/api/click-outs';
import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import * as events from '@/lib/api/events';
import { siteBaseUrl } from '@/lib/env';
import {
  holdTimeLeft,
  VENUE_HOLD_REFUSAL_TEXT,
  venuePromoRefusalText,
  venueSlotPriceLines,
} from '@/lib/venue-details';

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

/** No courts picked by the calendar (a stable default). */
const NO_PICK: readonly string[] = [];

export function VenueHoldSection({
  eventId,
  instantOn,
  paymentsOn,
  locked,
  picked = NO_PICK,
  venueBusinessId,
}: {
  readonly eventId: string;
  readonly instantOn: boolean;
  readonly paymentsOn: boolean;
  readonly locked: boolean;
  /** TASK-290: courts the calendar picked; ticked where they are still free. */
  readonly picked?: readonly string[];
  /**
   * TASK-339 · `MON-6`: the venue's listing, so following its own booking site
   * is counted. Without it the link opens uncounted.
   */
  readonly venueBusinessId?: string | undefined;
}): React.JSX.Element | null {
  const theme = useTheme();
  const countClickOut = useClickOut(venueBusinessId, 'venue_booking');
  const [read, setRead] = useState<Read | null>(null);
  const [chosen, setChosen] = useState<readonly string[]>(picked);
  const [failure, setFailure] = useState<string | null>(null);
  const [acceptRules, setAcceptRules] = useState(false);
  const [promoCode, setPromoCode] = useState('');
  /** A `rules` or `promo` refusal is drawn beside its control, not as the section's failure. */
  const [inline, setInline] = useState<{ readonly rules?: true; readonly promo?: string } | null>(
    null,
  );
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
    setInline(null);
    try {
      await run();
      setRead(await load());
      setChosen([]);
      setPromoCode('');
      setAcceptRules(false);
    } catch (caught) {
      const details =
        caught instanceof ApiError
          ? (caught.envelope.details as { reason?: unknown; promoRefusal?: unknown } | undefined)
          : undefined;
      const reason = details?.reason;
      if (reason === 'rules') {
        setInline({ rules: true });
        return;
      }
      if (reason === 'promo') {
        setInline({ promo: venuePromoRefusalText(details?.promoRefusal) });
        return;
      }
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
  const rules = hold?.rules ?? [];
  const promoBox = hold?.promoCodes === true;
  const free = new Set((hold?.freeUnits ?? []).map((unit) => unit.id));
  // A picked court taken since the calendar was read is simply not sent.
  const sending = chosen.filter((id) => free.has(id));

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
              {hold.reference === undefined ? null : (
                <Text
                  style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
                  testID="venue-hold-reference"
                >
                  {`Booking reference: ${hold.reference}. Quote it at the desk.`}
                </Text>
              )}
              {hold.promo === undefined ? null : (
                <Text style={muted} testID="venue-hold-promo">
                  {`Promo code ${hold.promo.code} applied.`}
                </Text>
              )}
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
                    selected={sending.includes(unit.id)}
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
              {rules.length === 0 ? null : (
                <View style={{ gap: theme.space[1] }} testID="venue-hold-rules">
                  <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
                    Court rules
                  </Text>
                  {rules.map((rule, index) => (
                    <Text
                      key={rule}
                      style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
                    >
                      {`${String(index + 1)}. ${rule}`}
                    </Text>
                  ))}
                  <Switch
                    label="I agree to these court rules"
                    checked={acceptRules}
                    onChange={setAcceptRules}
                    disabled={locked}
                    testID="venue-hold-accept-rules"
                  />
                  {inline?.rules === true ? (
                    <Text
                      accessibilityRole="alert"
                      style={{ ...theme.type.caption, color: theme.colors.danger }}
                      testID="venue-hold-rules-required"
                    >
                      Tick the box to agree to the court rules before holding.
                    </Text>
                  ) : null}
                </View>
              )}
              {promoBox ? (
                <Input
                  label="Promo code (optional)"
                  value={promoCode}
                  onChangeText={setPromoCode}
                  maxLength={24}
                  autoCapitalize="characters"
                  editable={!locked}
                  error={inline?.promo}
                  testID="venue-hold-promo-code"
                />
              ) : null}
              {locked ? null : (
                <Button
                  disabled={busy || (rules.length > 0 && !acceptRules)}
                  onPress={() =>
                    void act(async () =>
                      events.holdVenue(eventId, sending, {
                        ...(rules.length > 0 ? { acceptRules } : {}),
                        ...(promoBox ? { promoCode } : {}),
                      }),
                    )
                  }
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
                    if (url === undefined) return;
                    // Not awaited: the link opens whether or not the count is written.
                    countClickOut();
                    void WebBrowser.openBrowserAsync(url);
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
              {payment.promo === undefined ? null : (
                <Text style={muted} testID="venue-payment-promo">
                  {`Promo code ${payment.promo.code}: ${formatMoney(payment.promo.discountMinor, payment.currency)} off the courts.`}
                </Text>
              )}
              {payment.reference === undefined ? null : (
                <Text style={muted} testID="venue-payment-reference">
                  {`Booking reference ${payment.reference}`}
                </Text>
              )}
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
