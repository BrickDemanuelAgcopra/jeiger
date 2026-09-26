/**
 * Staging `fee_schedule` fixtures, so a staging charge earns a fee (`MON-1`,
 * `MON-2`).
 *
 * TASK-092d · PRD §12 q789 · the P41 `entitlements` precedent.
 *
 * ## Production stays empty
 *
 * `fee_schedule` ships empty (PRD §12 q33, `fees.ts`): a commission is a
 * commercial decision, and a stream with no row charges nothing — the
 * reversible direction. That holds in production and is not changed here. In
 * staging it means every ledger row records `fee_amount = 0` and the finance
 * reads have nothing to split, so staging gets **fixtures**, written only by
 * `db:seed:staging` (whose guard refuses production), every one carrying
 * {@link FIXTURE_NOTE} so nobody mistakes it for a price.
 *
 * ## Region and plan variants, and no global row
 *
 * Every launch stream (`LAUNCH_FEE_STREAMS`, `MON-2`) gets a row for the pilot
 * country, `CA`, in `CAD` — the only country the geo contributor seeds and the
 * currency every staging product is priced in. Two **plan** variants sit
 * beside them: `premium` pays no ticket fee (`RSVP-4`'s "premium fee
 * exemption", as a row rather than a branch) and `organizer_pro` pays a lower
 * venue-booking commission.
 *
 * There is **no global row**, deliberately. `FEE_ENGINE` refuses a row in
 * another currency rather than converting (`FeeCurrencyMismatchError`), and
 * `LedgerService.recordPriced` does not catch that — so a global row in `CAD`
 * would make a staging charge in any other currency fail to record. Outside
 * `CA` every stream is therefore unpriced, which is also the region variant:
 * the Revenue Streams read shows it as such.
 *
 * ## The amounts are fixtures
 *
 * Round numbers chosen to be obviously invented: the platform's own sales
 * (subscriptions, page upgrades, consumables) keep all of their price as fee,
 * which is what "net = gross" looks like on a sale JEIGER makes itself; the
 * auction rows carry a bid floor and ceiling (q508); commissions are a flat
 * percentage; the ticket fee is a two-rung ladder so a `tiered` row exists
 * somewhere. None of them is a decision.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  LAUNCH_FEE_STREAMS,
  type FeeScheduleInput,
  type FeeStream,
  type LaunchFeeStream,
} from '@jeiger/contracts';

import { seedId } from '../../infra/staging-seed/staging-seed.ids.js';
import type { StagingSeedLedger } from '../../infra/staging-seed/staging-seed.ledger.js';
import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { SEED_PLAN_KIND } from '../entitlement/staging-seed.contributor.js';
import { FeeService } from './fees/fee.service.js';

/** Written on every fixture row, so the console says what it is. */
export const FIXTURE_NOTE = 'Staging fixture — not a price (PRD §12 q789).';

/** The pilot country the geo contributor seeds, and its currency. */
const REGION = 'CA';
const CURRENCY = 'CAD';

/** In force from before any staging charge. */
const EFFECTIVE = '2026-01-01T00:00:00.000Z';

type FixtureTerms = Pick<FeeScheduleInput, 'feeType' | 'value' | 'tiers' | 'min' | 'max'>;

/**
 * The region row for each launch stream, keyed by `LaunchFeeStream` so a stream
 * `MON-2` gains is a compile error here. Indexed 1…13 in `LAUNCH_FEE_STREAMS` order.
 */
const REGION_TERMS: Readonly<Record<LaunchFeeStream, FixtureTerms>> = {
  ad_cpc: { feeType: 'pct', value: 10_000, min: 25, max: 2_500 },
  ad_cpm: { feeType: 'pct', value: 10_000, min: 100, max: 5_000 },
  page_upgrade: { feeType: 'pct', value: 10_000 },
  subscription_consumer: { feeType: 'pct', value: 10_000 },
  subscription_organizer: { feeType: 'pct', value: 10_000 },
  consumables: { feeType: 'pct', value: 10_000 },
  ticket_fee: {
    feeType: 'tiered',
    tiers: [
      { upTo: 5_000, bps: 500, fixed: 50 },
      { upTo: null, bps: 300, fixed: 0 },
    ],
  },
  dues_fee: { feeType: 'pct', value: 400 },
  commission_venue_booking: { feeType: 'pct', value: 1_000 },
  commission_gift: { feeType: 'pct', value: 1_000 },
  commission_costshare: { feeType: 'pct', value: 300 },
  commission_rps: { feeType: 'pct', value: 500 },
  gift_fee: { feeType: 'fixed', value: 150 },
};

/** The plan variants: a plan slug, the stream, and its terms. Indexed from 101. */
const PLAN_VARIANTS: readonly { slug: string; stream: FeeStream; terms: FixtureTerms }[] = [
  { slug: 'premium', stream: 'ticket_fee', terms: { feeType: 'pct', value: 0 } },
  {
    slug: 'organizer_pro',
    stream: 'commission_venue_booking',
    terms: { feeType: 'pct', value: 750 },
  },
];

export interface FeeFixture {
  readonly id: string;
  readonly input: FeeScheduleInput;
}

/**
 * Every fixture, with the plan variants whose plan is known.
 *
 * Pure, so a test can hold it to the catalogue without a database.
 *
 * @param planIdOf a plan's id by slug, or `undefined` when there is none.
 */
export function stagingFeeFixtures(planIdOf: (slug: string) => string | undefined): {
  readonly fixtures: readonly FeeFixture[];
  readonly missingPlans: readonly string[];
} {
  const base = {
    region: REGION,
    partnerId: null,
    effectiveDate: EFFECTIVE,
    currency: CURRENCY,
    active: true,
    note: FIXTURE_NOTE,
  } as const;

  const fixtures: FeeFixture[] = LAUNCH_FEE_STREAMS.map((stream, index) => ({
    id: seedId('fee', index + 1),
    input: { ...base, stream, planId: null, ...REGION_TERMS[stream] },
  }));

  const missingPlans: string[] = [];
  PLAN_VARIANTS.forEach((variant, index) => {
    const planId = planIdOf(variant.slug);
    if (planId === undefined) {
      missingPlans.push(variant.slug);
      return;
    }
    fixtures.push({
      id: seedId('fee', 101 + index),
      input: { ...base, stream: variant.stream, planId, ...variant.terms },
    });
  });

  return { fixtures, missingPlans };
}

@Injectable()
export class MonetizationStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(MonetizationStagingSeedContributor.name);

  readonly name = 'monetization';
  /**
   * After `entitlement` (60), which publishes the plan ids. Deliberately no
   * `needs`: the region rows need no plan, and an unmet `needs` throws and
   * stops every contributor after this one — a staging whose `plans` table was
   * never seeded would lose its businesses and role grants over two fee rows.
   * A missing plan is reported as deferred instead.
   */
  readonly order = 65;

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly fees: FeeService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    const known = new Set(ledger.keysOf(SEED_PLAN_KIND));
    const { fixtures, missingPlans } = stagingFeeFixtures((slug) =>
      known.has(slug) ? ledger.get(SEED_PLAN_KIND, slug) : undefined,
    );

    const written = await this.fees.seedFixtures(fixtures);
    this.logger.log(
      `staging seed: ${String(written)} fee_schedule fixture row(s) written of ${String(fixtures.length)}`,
    );

    const deferred: Record<string, string> = {
      'fee_schedule:global':
        `no global row — FEE_ENGINE refuses a row in another currency, so a ${CURRENCY} global row ` +
        `would fail every staging charge in any other currency; outside ${REGION} every stream is unpriced`,
    };
    for (const slug of missingPlans) {
      deferred[`fee_schedule:${slug}`] =
        `there is no plan with slug "${slug}" — run \`pnpm --filter api db:seed\` first`;
    }
    return { written: { fee_schedule: written }, deferred };
  }
}
