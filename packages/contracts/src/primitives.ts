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
 * The identifier of *any* entity, surrogate key or not.
 *
 * Most JEIGER entities are keyed by a uuid, but not all of them: a `config` row
 * is identified by `<key>@<scope>` and a `feature_flags` row by its key. The
 * same reasoning already applies to `admin_audit.entity_id`, which PDD §5.2
 * types as `text` — "an audit log that cannot record an action because the id is
 * the wrong shape is worse than one holding a string", and a domain event that
 * cannot name its own subject is worse in exactly the same way.
 *
 * Deliberately *not* a bare string: the natural-key branch is bounded and
 * excludes whitespace and control characters, so an id stays safe to put in a
 * log line, a Redis Stream field and a URL path segment.
 */
export const EntityIdSchema = z.union([
  IdSchema,
  z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.:@+-]*$/u, 'Expected a uuid or a natural key'),
]);
export type EntityId = z.infer<typeof EntityIdSchema>;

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
