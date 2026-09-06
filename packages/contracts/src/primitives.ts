/**
 * Primitive value schemas shared by every other contract in this package.
 *
 * These exist so that "an id", "a timestamp" or "an amount of money" has one
 * definition across `apps/api`, `apps/web`, `apps/business`, `apps/admin` and
 * `apps/mobile`, rather than one per call site.
 */

import { z } from 'zod';

/** Surrogate key for every relational entity (PDD §5.2 uses `uuid` throughout). */
export const IdSchema = z.uuid();
export type Id = z.infer<typeof IdSchema>;

/**
 * An instant, always serialised as an ISO-8601 string with an offset.
 *
 * The API never emits a naive local time: regions have their own timezone
 * (CLAUDE.md → Frontend, i18n per region) so a wall-clock string is ambiguous.
 */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

/**
 * Money, in integer minor units.
 *
 * CLAUDE.md, "Money": *integer minor units* — a float never represents an
 * amount anywhere in JEIGER. Negative values are legal: `coin_ledger` and
 * `transactions` record movements in both directions.
 */
export const MinorUnitsSchema = z.int();
export type MinorUnits = z.infer<typeof MinorUnitsSchema>;

/** ISO-4217 alphabetic currency code, upper case. */
export const CurrencyCodeSchema = z
  .string()
  .length(3)
  .regex(/^[A-Z]{3}$/u, 'Expected an ISO-4217 alphabetic currency code');
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

/** ISO-3166-1 alpha-2 country code, upper case — the unit of geo eligibility (PDD §6). */
export const CountryCodeSchema = z
  .string()
  .length(2)
  .regex(/^[A-Z]{2}$/u, 'Expected an ISO-3166-1 alpha-2 country code');
export type CountryCode = z.infer<typeof CountryCodeSchema>;

/** An amount of money: value plus the currency it is denominated in. */
export const MoneySchema = z
  .object({
    amount: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
  })
  .strict();
export type Money = z.infer<typeof MoneySchema>;
