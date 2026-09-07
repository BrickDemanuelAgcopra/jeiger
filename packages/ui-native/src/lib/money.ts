/**
 * Money formatting.
 *
 * Byte-for-byte the same rules as `packages/ui/src/lib/money.ts`, kept as a
 * sibling rather than shared through a package: an eight-line pure module is
 * not worth a fourth workspace package, and `test/money.test.ts` in both
 * packages asserts the same behaviour so they cannot drift silently.
 *
 * Every amount that crosses into this package is an **integer in the currency's
 * minor unit** — cents, pence, yen. CLAUDE.md forbids floating-point money
 * anywhere in JEIGER, and presentation is exactly where the rule tends to leak:
 * a component that took `48.5` would force the caller to divide, and the
 * division is where the cent goes missing.
 *
 * `Intl.NumberFormat` supplies the minor-unit exponent per currency, so JPY
 * (0 decimals) and USD (2) both round-trip correctly without a lookup table.
 */

/** How many minor units make one major unit, per `Intl`'s own currency data. */
function minorUnitScale(currency: string, locale?: string): number {
  const digits =
    new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  return 10 ** digits;
}

/**
 * Format an integer minor-unit amount, e.g. `formatMoney(4800, 'USD')` → `$48.00`.
 *
 * The division happens once, here, against the currency's own exponent — not at
 * each call site with a hard-coded `/ 100`.
 */
export function formatMoney(minorUnits: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(
    minorUnits / minorUnitScale(currency, locale),
  );
}

/**
 * Format without the trailing minor units, e.g. `$48`.
 *
 * For dense surfaces — a price pill on a masonry card — where `.00` is noise.
 * A non-zero remainder keeps its decimals rather than being silently rounded
 * away, because `$48` for `$48.50` is a wrong price, not a compact one.
 */
export function formatMoneyCompact(minorUnits: number, currency: string, locale?: string): string {
  const scale = minorUnitScale(currency, locale);
  const whole = minorUnits % scale === 0;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    ...(whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  }).format(minorUnits / scale);
}

/**
 * A participant's share of a total, in minor units.
 *
 * Integer arithmetic throughout: `Math.round` runs on the minor-unit product,
 * so no float ever represents an amount. The remainder from rounding is *not*
 * silently absorbed here — `apportion` returns the exact split and the
 * settlement engine (PDD §8.3) owns which participant carries the odd cent.
 */
export function shareOf(totalMinor: number, percent: number): number {
  return Math.round((totalMinor * percent) / 100);
}
