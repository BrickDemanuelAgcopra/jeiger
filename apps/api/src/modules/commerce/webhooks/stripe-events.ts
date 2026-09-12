/**
 * Reading a Stripe event payload safely.
 *
 * Every handler in this folder works from the *stored* `payload_json` rather
 * than from a `Stripe.Event` object, for two reasons that both matter:
 *
 * 1. **A redriven handler must see exactly what arrived.** The row is the
 *    evidence; re-fetching from Stripe would run the handler against a later
 *    state and make a replay non-deterministic.
 * 2. **The worker half has no `Stripe` types in hand.** The dispatcher is
 *    called from the controller and (later) from a redrive; typing it to the
 *    vendor's `Event` would drag the SDK's shape through both.
 *
 * So the payload is `unknown` and every read goes through one of these
 * accessors. They are deliberately permissive — a missing field is `null`, not
 * a throw — because a handler that crashes on an unexpected payload makes
 * Stripe retry it for ever, and the outcome that is actually wanted is a
 * `failed` row an operator can look at.
 *
 * The one exception is `objectOf`, which throws: an event with no `data.object`
 * is not a Stripe event, and there is nothing any handler could do with it.
 */

/** The `data.object` of a Stripe event. */
export function objectOf(payload: unknown): Record<string, unknown> {
  const data = (payload as { data?: { object?: unknown } } | null)?.data?.object;
  if (data === null || typeof data !== 'object') {
    throw new Error('Stripe event has no data.object');
  }
  return data as Record<string, unknown>;
}

export function str(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function num(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function bool(source: Record<string, unknown>, key: string): boolean {
  return source[key] === true;
}

/** A Unix-seconds field as a `Date`. */
export function seconds(source: Record<string, unknown>, key: string): Date | null {
  const value = num(source, key);
  return value === null ? null : new Date(value * 1_000);
}

/**
 * A field that is either an id string or an expanded object.
 *
 * Stripe expands inconsistently — the same field is a string in one event and
 * an object in another depending on what the endpoint asked for — and every
 * handler needs the id either way.
 */
export function idOf(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  if (typeof value === 'string' && value.length > 0) return value;
  if (value !== null && typeof value === 'object') {
    return str(value as Record<string, unknown>, 'id');
  }
  return null;
}

/** A nested object, or an empty one. */
export function nested(source: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = source[key];
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** A `metadata` value JEIGER itself set. */
export function metadata(source: Record<string, unknown>, key: string): string | null {
  return str(nested(source, 'metadata'), key);
}

/** An array of strings, or an empty array. */
export function strings(source: Record<string, unknown>, key: string): string[] {
  const value = source[key];
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** An ISO-4217 code upper-cased, or a fallback. */
export function currencyOf(source: Record<string, unknown>, fallback = 'USD'): string {
  return (str(source, 'currency') ?? fallback).toUpperCase();
}

/**
 * The subscription id an invoice belongs to.
 *
 * In API version `2026-08-26.dahlia` this moved to
 * `parent.subscription_details.subscription` — it is no longer a top-level
 * `subscription` field. Both are read, newest first, so a deployment pinned to
 * an older account default still resolves.
 */
export function invoiceSubscriptionId(invoice: Record<string, unknown>): string | null {
  const parent = nested(invoice, 'parent');
  const details = nested(parent, 'subscription_details');
  return idOf(details, 'subscription') ?? idOf(invoice, 'subscription');
}

/**
 * The billing period of a subscription payload.
 *
 * Also moved in `2026-08-26.dahlia`: `current_period_start`/`end` are on each
 * `items.data[]` entry rather than on the subscription. The top-level fields
 * are read as a fallback for the same reason as above.
 */
export function subscriptionPeriod(subscription: Record<string, unknown>): {
  start: Date | null;
  end: Date | null;
} {
  const items = nested(subscription, 'items');
  const data = items['data'];
  const first =
    Array.isArray(data) && data.length > 0 ? (data[0] as Record<string, unknown>) : null;

  return {
    start:
      (first === null ? null : seconds(first, 'current_period_start')) ??
      seconds(subscription, 'current_period_start'),
    end:
      (first === null ? null : seconds(first, 'current_period_end')) ??
      seconds(subscription, 'current_period_end'),
  };
}

/** The total tax on an invoice — `total_taxes[]`, summed. */
export function invoiceTax(invoice: Record<string, unknown>): number {
  const taxes = invoice['total_taxes'];
  if (!Array.isArray(taxes)) return 0;
  return taxes.reduce<number>((total, entry) => {
    const amount = num(entry as Record<string, unknown>, 'amount');
    return total + (amount ?? 0);
  }, 0);
}

/**
 * The customer balance an invoice consumed — feature map §28's "credits".
 *
 * Floored at zero: a *negative* difference means the invoice added to the
 * balance rather than drawing on it, which is not a credit applied.
 */
export function invoiceCredit(invoice: Record<string, unknown>): number {
  const starting = num(invoice, 'starting_balance') ?? 0;
  const ending = num(invoice, 'ending_balance') ?? 0;
  return Math.max(0, starting - ending);
}
