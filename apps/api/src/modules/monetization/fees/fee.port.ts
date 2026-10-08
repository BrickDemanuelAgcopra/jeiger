/**
 * `FEE_ENGINE` — "what does JEIGER charge for this?", answered without anybody
 * importing this module (`MON-1`).
 *
 * Eight prompts after this one charge somebody: gifts (P76), settlements and
 * the RPS-loser payment (P77), mobile billing (P78), ads (P79), tickets and
 * dues (P86), boosts (P87), the API's overage (P91), virtual goods (P102).
 * Every one of them has to resolve a fee, and not one of them may read
 * `fee_schedule` — CLAUDE.md's module rule. So the question is a port, exactly
 * as `RESTRICTIONS` and `SOCIAL_GRAPH` are.
 *
 * ## It fails *open*, and that is deliberate
 *
 * An unreachable `fee_schedule` answers **no fee** — `resolveFeeMissing` —
 * logged at `error`. That is the opposite of `RESTRICTIONS`, and the asymmetry
 * is the point: a restriction leaking through is the platform failing to
 * enforce a safety decision, while a fee that fails to resolve costs JEIGER a
 * commission on one transaction. Failing closed here would mean a database
 * blip stops people paying each other — an outage of the product, to protect
 * revenue that is a rounding error next to it.
 *
 * The same reasoning is why a stream with *no row* is not an error: the table
 * ships empty (PRD §12 question 33) and a platform with no monetization
 * configured must still be able to take a payment. Both cases are visible
 * rather than silent — a zero `fee_amount` on a `transactions` row is exactly
 * what the finance console shows as "revenue nobody has priced yet", and the
 * unreachable case additionally logs.
 *
 * ## What it does not do
 *
 * It does not charge, record or convert. Resolving a fee is arithmetic on a
 * table; taking the money is `modules/commerce`, and a currency mismatch
 * between the resolved row and the amount is refused rather than converted —
 * see {@link FeeCurrencyMismatchError}.
 */

import type { AppliedFee, FeeScheduleRow, FeeStream } from '@jeiger/contracts';

export const FEE_ENGINE = Symbol('FEE_ENGINE');

/** What the caller knows about the charge. */
export interface FeeQuery {
  readonly stream: FeeStream;
  /** ISO-3166-1 alpha-2. A caller that cannot be placed omits it and matches only global rows. */
  readonly region?: string | undefined;
  /** The plan in force for the payer, when there is one. */
  readonly planId?: string | undefined;
  /** The integration partner, affiliate or certified member, when there is one. */
  readonly partnerId?: string | undefined;
  /**
   * TASK-107b · the white-label brand the movement goes through (ADR-170 §3).
   * When the query names no partner, the brand's **operator partner** is the
   * partner — so a brand's prices are `fee_schedule` rows keyed on it, and a
   * stream it has no row for falls through to the plan, region and global
   * rows like everybody else's. Omitted, the request's ambient brand is used;
   * `null` is the core, explicitly (a job pricing a core account's charge).
   */
  readonly brandId?: string | null | undefined;
  /** The instant the fee is charged *for*; defaults to now. */
  readonly at?: Date | undefined;
}

/** The answer, plus the row it came from so a `transactions` row can cite it. */
export interface ResolvedFee extends AppliedFee {
  /** The winning row, or `null` when nothing applied. */
  readonly row: FeeScheduleRow | null;
  /** The currency the fee is expressed in — the row's, or the caller's when none applied. */
  readonly currency: string;
}

/**
 * A resolved row prices in a currency the charge is not in.
 *
 * Refused rather than converted. A fee schedule in USD applied to a EUR basket
 * is a *configuration* bug — somebody wrote a global row in one currency for a
 * platform that sells in several — and converting here would turn it into a
 * quietly wrong number on every invoice in Europe, at whatever rate this
 * process happened to have. The console surfaces it; `resolveFee` throws.
 */
export class FeeCurrencyMismatchError extends Error {
  constructor(
    readonly stream: FeeStream,
    readonly rowCurrency: string,
    readonly chargeCurrency: string,
  ) {
    super(
      `The fee schedule for "${stream}" prices in ${rowCurrency} but the charge is in ${chargeCurrency}. ` +
        'Write a fee_schedule row for this currency rather than converting.',
    );
    this.name = 'FeeCurrencyMismatchError';
  }
}

export interface FeeEnginePort {
  /**
   * PDD §13's `resolveFee(stream, region, planId, partnerId, at)`, plus the
   * amount it is charged on.
   *
   * @param baseAmount Minor units of `currency`, non-negative.
   * @throws FeeCurrencyMismatchError when the winning row prices in another
   * currency. Never throws for a missing row or an unreachable store.
   */
  resolveFee(query: FeeQuery, baseAmount: number, currency: string): Promise<ResolvedFee>;

  /**
   * Every row that applies, most specific first — the console's "why was I
   * charged this" panel.
   *
   * Separate from `resolveFee` so the hot path answers with one row and the
   * explanation costs a second call rather than every charge paying for it.
   */
  explain(query: FeeQuery): Promise<readonly FeeScheduleRow[]>;

  /**
   * P92a · `MON-5`. The partner a `fee_schedule` row is keyed on, so a
   * `transactions` row that cites the row carries the partner too.
   *
   * `null` for no such row, a row keyed on no partner, or a store that cannot
   * answer — never a throw, for `resolveFee`'s reason: attributing a charge must
   * not stop it being recorded.
   */
  partnerOf(feeScheduleId: string): Promise<string | null>;
}
