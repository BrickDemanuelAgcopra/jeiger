/**
 * Invoicing the advertising sold outside the auction — email placements and
 * syndicated network spend — on the advertiser's daily invoice (TASK-106k ·
 * `MON-3` "syndicated and email ads"; ADR-169; PRD §12 q1126–q1128).
 *
 * Three parts make one invoice per advertiser and currency, each rounded down
 * on its own so an advertiser is never charged a fraction (P79's rule):
 *
 * - **auction** — the completed days' accrued spend, in milli-minor units;
 * - **email** — every send group not yet invoiced at its booking's frozen
 *   per-thousand price: `price × recipients` milli-minor units, which is
 *   exactly `emailAdChargeOf` once divided;
 * - **syndicated** — what the networks report as gross for the advertiser's
 *   campaigns, **net of what earlier invoices already billed** of each day: a
 *   network may restate a day, and each invoice bills only the difference.
 *   A restatement downwards is a negative difference, netted against the
 *   other syndicated days on the same invoice; when the syndicated net is not
 *   positive, nothing syndicated is claimed and it waits for later days
 *   (a credit carried by not claiming, never refunded — q1166).
 *
 * The network's share travels with each day's difference the same way, so the
 * shares JEIGER owes the networks are recorded on the invoice that billed the
 * gross they are a share of.
 */

import { z } from 'zod';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import {
  apportionByWeight,
  adInvoiceSplit,
  type AdInvoiceSplit,
  type AdSpendPart,
} from './finance-analytics.js';

/** Milli-minor units per minor unit — `ads.ts`'s `MILLIS_PER_MINOR`. */
const MILLIS = 1000;

/** One email send group's charge in milli-minor units: exact, rounded at the invoice. */
export function emailSendMillisOf(pricePerThousandMinor: number, recipients: number): number {
  if (!Number.isSafeInteger(pricePerThousandMinor) || pricePerThousandMinor < 0) {
    throw new RangeError(`A price must be a non-negative integer, got ${pricePerThousandMinor}`);
  }
  if (!Number.isSafeInteger(recipients) || recipients < 0) {
    throw new RangeError(`Recipients must be a non-negative integer, got ${recipients}`);
  }
  return pricePerThousandMinor * recipients;
}

/** One reported campaign-day at a network, and what invoices have already billed of it. */
export interface SyndicatedDayToBill {
  readonly dailyId: string;
  readonly grossMinor: number;
  readonly shareMinor: number;
  readonly billedGrossMinor: number;
  readonly billedShareMinor: number;
}

/** One day's difference an invoice claims. */
export interface SyndicatedLine {
  readonly dailyId: string;
  readonly grossMinor: number;
  readonly shareMinor: number;
}

/**
 * What an invoice raised now bills of the syndicated days: each day's
 * difference from what was billed, and their net. `lines` is empty — nothing
 * is claimed — when the net gross is not positive.
 */
export function syndicatedToInvoice(days: readonly SyndicatedDayToBill[]): {
  lines: SyndicatedLine[];
  grossMinor: number;
  shareMinor: number;
} {
  const lines = days
    .map((day) => ({
      dailyId: day.dailyId,
      grossMinor: day.grossMinor - day.billedGrossMinor,
      shareMinor: day.shareMinor - day.billedShareMinor,
    }))
    .filter((line) => line.grossMinor !== 0 || line.shareMinor !== 0);
  const grossMinor = lines.reduce((sum, line) => sum + line.grossMinor, 0);
  if (grossMinor <= 0) return { lines: [], grossMinor: 0, shareMinor: 0 };
  return {
    lines,
    grossMinor,
    shareMinor: lines.reduce((sum, line) => sum + line.shareMinor, 0),
  };
}

/** The three parts of one advertising invoice, each rounded down on its own, and their sum. */
export interface AdInvoiceTotal {
  readonly auctionMinor: number;
  readonly emailMinor: number;
  readonly syndicatedMinor: number;
  readonly amountMinor: number;
}

export function adInvoiceTotalOf(parts: {
  readonly spendMillis: number;
  readonly emailMillis: number;
  readonly syndicatedMinor: number;
}): AdInvoiceTotal {
  for (const [name, value] of Object.entries(parts)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${name} must be a safe non-negative integer, got ${String(value)}`);
    }
  }
  const auctionMinor = Math.floor(parts.spendMillis / MILLIS);
  const emailMinor = Math.floor(parts.emailMillis / MILLIS);
  return {
    auctionMinor,
    emailMinor,
    syndicatedMinor: parts.syndicatedMinor,
    amountMinor: auctionMinor + emailMinor + parts.syndicatedMinor,
  };
}

/**
 * `ad_invoices.split_json` for an invoice with all three parts: the auction's
 * CPC/CPM lines as {@link adInvoiceSplit} apportions them, then `email` and
 * `syndicated` lines at their exact amounts; markets apportioned within each
 * part by its own weights (a syndicated day restated downwards weighs
 * nothing). Reporting only — the advertiser is charged the one amount. Each
 * list sums to the invoice.
 */
export function adChannelInvoiceSplit(input: {
  readonly total: AdInvoiceTotal;
  readonly auction: readonly AdSpendPart[];
  readonly email: readonly { readonly market: string | null; readonly millis: number }[];
  readonly syndicated: readonly { readonly market: string | null; readonly grossMinor: number }[];
}): AdInvoiceSplit {
  const auction =
    input.total.auctionMinor === 0 && input.auction.length === 0
      ? { lines: [], markets: [] }
      : adInvoiceSplit(input.total.auctionMinor, input.auction);
  const markets = new Map<string | null, number>(
    auction.markets.map((entry) => [entry.market, entry.amount]),
  );
  const spread = (
    amount: number,
    weighted: readonly { market: string | null; weight: number }[],
  ) => {
    if (amount === 0) return;
    const shares = apportionByWeight(
      amount,
      weighted.map((entry) => Math.max(0, entry.weight)),
    );
    weighted.forEach((entry, index) => {
      markets.set(entry.market, (markets.get(entry.market) ?? 0) + (shares[index] ?? 0));
    });
  };
  spread(
    input.total.emailMinor,
    input.email.map((part) => ({ market: part.market, weight: part.millis })),
  );
  spread(
    input.total.syndicatedMinor,
    input.syndicated.map((part) => ({ market: part.market, weight: part.grossMinor })),
  );
  return {
    lines: [
      ...auction.lines,
      ...(input.total.emailMinor > 0
        ? [{ line: 'email' as const, amount: input.total.emailMinor }]
        : []),
      ...(input.total.syndicatedMinor > 0
        ? [{ line: 'syndicated' as const, amount: input.total.syndicatedMinor }]
        : []),
    ],
    markets: [...markets.entries()]
      .filter(([, amount]) => amount > 0)
      .toSorted(([a], [b]) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1))
      .map(([market, amount]) => ({ market, amount })),
  };
}

/*
 * ---------------------------------------------------------------------------
 * Ad credits (TASK-318 · `ADS-4`, PRD §12 q1515; PDD §8.17)
 * ---------------------------------------------------------------------------
 *
 * A credit is advertising given back — for a click that should not have been
 * charged, an invalid sponsored lead, or goodwill — never cash. It buys back
 * **auction spend** on the advertiser's next invoice: email placements and
 * network spend are bought at a stated price and are not what a credit is for.
 *
 * The ledger is append-only: a `grant` adds, an `apply` spends on one invoice,
 * a `void` takes back what is left of a grant made in error. The balance is
 * their sum per advertiser and currency, and is never negative.
 */

/** What an entry does to the balance. */
export const AD_CREDIT_KINDS = ['grant', 'apply', 'void'] as const;
export type AdCreditKind = (typeof AD_CREDIT_KINDS)[number];

/** Why a credit was granted. `lead` is an invalid sponsored lead (`SVC-2`). */
export const AD_CREDIT_SOURCES = ['goodwill', 'invalid_clicks', 'lead'] as const;
export type AdCreditSource = (typeof AD_CREDIT_SOURCES)[number];

/** The balance a list of entries leaves. */
export function adCreditBalanceOf(
  entries: readonly { readonly kind: AdCreditKind; readonly amountMinor: number }[],
): number {
  let balance = 0;
  for (const entry of entries) {
    balance += entry.kind === 'grant' ? entry.amountMinor : -entry.amountMinor;
  }
  return balance;
}

/**
 * Spend a credit balance on an invoice being raised: at most the balance and
 * at most the auction part. What is charged is the total it returns, and the
 * invoice's revenue split is apportioned over that — credited advertising is
 * not revenue.
 */
export function applyAdCredit(
  total: AdInvoiceTotal,
  balanceMinor: number,
): { readonly total: AdInvoiceTotal; readonly creditMinor: number } {
  if (!Number.isSafeInteger(balanceMinor)) {
    throw new RangeError(`A credit balance must be a safe integer, got ${String(balanceMinor)}`);
  }
  const creditMinor = Math.max(0, Math.min(balanceMinor, total.auctionMinor));
  if (creditMinor === 0) return { total, creditMinor: 0 };
  return {
    total: {
      ...total,
      auctionMinor: total.auctionMinor - creditMinor,
      amountMinor: total.amountMinor - creditMinor,
    },
    creditMinor,
  };
}

/** Why a grant or a void is refused. */
export type AdCreditRefusal = 'not_positive' | 'not_a_grant' | 'already_voided' | 'nothing_left';

/**
 * What voiding a grant may take back: what the balance still holds, up to the
 * grant's amount. A grant already spent on invoices cannot be clawed back from
 * them — the invoices are raised — so only what is left goes.
 */
export function adCreditVoidable(
  grant: { readonly kind: AdCreditKind; readonly amountMinor: number },
  alreadyVoided: boolean,
  balanceMinor: number,
): { readonly amountMinor: number } | { readonly refusal: AdCreditRefusal } {
  if (grant.kind !== 'grant') return { refusal: 'not_a_grant' };
  if (alreadyVoided) return { refusal: 'already_voided' };
  const amountMinor = Math.min(grant.amountMinor, Math.max(0, balanceMinor));
  return amountMinor > 0 ? { amountMinor } : { refusal: 'nothing_left' };
}

/** One entry of the ledger, as a dashboard or a console reads it. */
export const AdCreditEntrySchema = z
  .object({
    id: IdSchema,
    kind: z.enum(AD_CREDIT_KINDS),
    amountMinor: MinorUnitsSchema.positive(),
    currency: CurrencyCodeSchema,
    source: z.enum(AD_CREDIT_SOURCES).nullable(),
    reason: z.string().nullable(),
    invoiceId: IdSchema.nullable(),
    grantId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdCreditEntry = z.infer<typeof AdCreditEntrySchema>;

/** `GET …/ads/credits`: what is left per currency, and the entries newest first. */
export const AdCreditsSchema = z
  .object({
    balances: z.array(
      z.object({ currency: CurrencyCodeSchema, balanceMinor: MinorUnitsSchema }).strict(),
    ),
    entries: z.array(AdCreditEntrySchema),
  })
  .strict();
export type AdCredits = z.infer<typeof AdCreditsSchema>;

/** `POST /admin/ads/advertisers/:businessId/credits`. */
export const AdCreditGrantSchema = z
  .object({
    amountMinor: MinorUnitsSchema.positive(),
    currency: CurrencyCodeSchema,
    source: z.enum(AD_CREDIT_SOURCES),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export type AdCreditGrant = z.infer<typeof AdCreditGrantSchema>;

/** `POST /admin/ads/credits/:creditId/void`. */
export const AdCreditVoidSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export type AdCreditVoid = z.infer<typeof AdCreditVoidSchema>;

/*
 * ---------------------------------------------------------------------------
 * Retrying a declined card (TASK-318 · PRD §12 q516)
 * ---------------------------------------------------------------------------
 */

/**
 * `ads.card_retry_days` — how many days after each declined charge the daily
 * run tries the saved card again: `[3, 5]` retries three days after the first
 * decline and five days after the second, then stops. Empty, the shipped
 * value, is the rule since P79: no retry, the billing member pays by hand.
 */
export const AdCardRetryDaysSchema = z.array(z.int().min(1).max(60)).max(6);
export type AdCardRetryDays = z.infer<typeof AdCardRetryDaysSchema>;

const DAY_MS = 86_400_000;

/**
 * When a failed invoice is next charged, or `null` when it is not: the
 * schedule is spent, or there was no card to charge (`no_method` — a retry
 * would find none again). `attempts` counts every charge made so far, the one
 * that just failed included.
 */
export function adCardRetryAt(
  schedule: readonly number[],
  attempts: number,
  failedAt: Date,
  lastError: string | null,
): Date | null {
  if (lastError === 'no_method') return null;
  const days = schedule[attempts - 1];
  if (attempts < 1 || days === undefined) return null;
  return new Date(failedAt.getTime() + days * DAY_MS);
}
