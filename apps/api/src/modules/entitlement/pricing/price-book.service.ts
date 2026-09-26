/**
 * The price book's writes and reads for the console (TASK-092c · `MON-3`;
 * ADR-123): scheduling a price, ending one, withdrawing one that has not taken
 * effect, price tests and their lifecycle, a quote preview and the parity
 * report. Resolution itself is `PlanPricingService.quote` — this service never
 * decides a price, it only writes the rows that do.
 *
 * **"Now" is the database's.** Every write takes `now()` from PostgreSQL inside
 * its transaction, because the trigger that decides whether a price has taken
 * effect reads `now()` too: a price stamped with the API's clock while the
 * database's ran a few hundred milliseconds behind was, to the trigger, a price
 * that had not started yet — and could be deleted (the P92a clock trap, found
 * by this task's integration suite).
 *
 * Every write is audited in its own transaction (`AuditService`, CLAUDE.md),
 * and every write is the only kind the table allows: `plan_prices_frozen`
 * refuses an edit of a price and the deletion of one that has taken effect, so
 * the checks here turn those into the console's 400/409 rather than a 500.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type EntityManager } from 'typeorm';
import {
  PRICE_PLATFORMS,
  PRICE_TEST_TRANSITIONS,
  introOfferExpressible,
  withinParityTolerance,
  type PriceParityReport,
  type PricePlatform,
  type PriceQuote,
  type PriceRow,
  type PriceRowInput,
  type PriceTest,
  type PriceTestInput,
  type PriceTestStatus,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  PLAN_PRICE_AUDIT_ENTITY_TYPE,
  PRICE_BOOK_AUDIT_ACTIONS,
  PRICE_TEST_AUDIT_ENTITY_TYPE,
} from '../entitlement.constants.js';
import { Plan } from '../entities/plan.entity.js';
import { PlanPriceRow, PriceTestRow } from '../entities/price-book.entity.js';
import { PlanPricingService } from '../subscriptions/plan-pricing.service.js';

/** A refusal the controller renders: `not_found` 404, `conflict` 409, the rest 400. */
export class PriceBookRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'invalid' | 'conflict',
    message: string,
  ) {
    super(message);
    this.name = 'PriceBookRejectedError';
  }
}

/**
 * How far in the past an `effectiveFrom` may be and still count as "now": a
 * console's clock and a request's latency, never a way to backdate a price.
 */
const NOW_SLACK_MS = 60_000;

@Injectable()
export class PriceBookService {
  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectRepository(PlanPriceRow) private readonly prices: Repository<PlanPriceRow>,
    @InjectRepository(PriceTestRow) private readonly tests: Repository<PriceTestRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly pricing: PlanPricingService,
    private readonly config: ConfigStore,
  ) {}

  async list(planId: string): Promise<PriceRow[]> {
    await this.planOrThrow(planId);
    const rows = await this.prices.find({
      where: { planId },
      order: { effectiveFrom: 'DESC', createdAt: 'DESC' },
    });
    return rows.map(toPriceRow);
  }

  /** Schedule a price. `effectiveFrom` omitted is now; a past instant is refused. */
  async schedule(planId: string, input: PriceRowInput, actorId: string | null): Promise<PriceRow> {
    const plan = await this.planOrThrow(planId);
    if (input.intro != null && !introOfferExpressible(plan.interval)) {
      throw new PriceBookRejectedError(
        'invalid',
        `A ${plan.interval} plan cannot carry an intro offer: discounts are counted in months.`,
      );
    }
    if (input.priceTestId != null) {
      const test = await this.tests.findOne({ where: { id: input.priceTestId } });
      if (test === null || test.planId !== planId) {
        throw new PriceBookRejectedError('invalid', 'That price test is not on this plan.');
      }
      if (test.status === 'ended') {
        throw new PriceBookRejectedError('conflict', 'That price test has ended.');
      }
      if (!test.variants.some((variant) => variant.key === input.variant)) {
        throw new PriceBookRejectedError('invalid', 'That test has no such variant.');
      }
    }

    return this.dataSource.transaction(async (manager) => {
      const now = await databaseNow(manager);
      const from = input.effectiveFrom == null ? now : new Date(input.effectiveFrom);
      if (from.getTime() < now.getTime() - NOW_SLACK_MS) {
        throw new PriceBookRejectedError(
          'invalid',
          'A price cannot start in the past: what somebody was charged is not rewritten.',
        );
      }
      if (input.effectiveUntil != null && Date.parse(input.effectiveUntil) <= from.getTime()) {
        throw new PriceBookRejectedError('invalid', 'A price must end after it starts.');
      }
      const repository = manager.getRepository(PlanPriceRow);
      const saved = await repository.save(
        repository.create({
          planId,
          country: input.country ?? null,
          platform: input.platform ?? null,
          currency: input.currency,
          amount: input.amount,
          introAmount: input.intro?.amount ?? null,
          introPeriods: input.intro?.periods ?? null,
          priceTestId: input.priceTestId ?? null,
          variant: input.variant ?? null,
          effectiveFrom: from,
          effectiveUntil: input.effectiveUntil == null ? null : new Date(input.effectiveUntil),
          createdBy: actorId,
        }),
      );
      const row = toPriceRow(saved);
      await this.audit.record(
        {
          actorId,
          action: PRICE_BOOK_AUDIT_ACTIONS.schedule,
          entityType: PLAN_PRICE_AUDIT_ENTITY_TYPE,
          entityId: saved.id,
          before: null,
          after: row,
        },
        manager,
      );
      return row;
    });
  }

  /**
   * End a price at `until` — the one edit a price allows. A price already over
   * is history and does not move; the end cannot be put before now (that
   * would rewrite what was charged) or before the price starts.
   */
  async end(planId: string, rowId: string, until: Date, actorId: string | null): Promise<PriceRow> {
    return this.dataSource.transaction(async (manager) => {
      const now = await databaseNow(manager);
      const repository = manager.getRepository(PlanPriceRow);
      const row = await repository.findOne({
        where: { id: rowId, planId },
        lock: { mode: 'pessimistic_write' },
      });
      if (row === null) throw new PriceBookRejectedError('not_found', 'There is no such price.');
      if (row.effectiveUntil !== null && row.effectiveUntil.getTime() <= now.getTime()) {
        throw new PriceBookRejectedError('conflict', 'That price has already ended.');
      }
      if (until.getTime() < now.getTime() - NOW_SLACK_MS) {
        throw new PriceBookRejectedError('invalid', 'A price cannot be ended in the past.');
      }
      if (until.getTime() <= row.effectiveFrom.getTime()) {
        throw new PriceBookRejectedError(
          'invalid',
          'A price must end after it starts; withdraw a price that has not started instead.',
        );
      }
      const before = toPriceRow(row);
      row.effectiveUntil = until;
      const saved = await repository.save(row);
      const after = toPriceRow(saved);
      await this.audit.record(
        {
          actorId,
          action: PRICE_BOOK_AUDIT_ACTIONS.end,
          entityType: PLAN_PRICE_AUDIT_ENTITY_TYPE,
          entityId: row.id,
          before,
          after,
        },
        manager,
      );
      return after;
    });
  }

  /** Withdraw a price that has not taken effect. One that has is ended instead. */
  async withdraw(planId: string, rowId: string, actorId: string | null): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const now = await databaseNow(manager);
      const repository = manager.getRepository(PlanPriceRow);
      const row = await repository.findOne({
        where: { id: rowId, planId },
        lock: { mode: 'pessimistic_write' },
      });
      if (row === null) throw new PriceBookRejectedError('not_found', 'There is no such price.');
      if (row.effectiveFrom.getTime() <= now.getTime()) {
        throw new PriceBookRejectedError(
          'conflict',
          'That price has taken effect; end it rather than deleting it.',
        );
      }
      await this.audit.record(
        {
          actorId,
          action: PRICE_BOOK_AUDIT_ACTIONS.withdraw,
          entityType: PLAN_PRICE_AUDIT_ENTITY_TYPE,
          entityId: row.id,
          before: toPriceRow(row),
          after: null,
        },
        manager,
      );
      await repository.delete({ id: row.id });
    });
  }

  /** The book's answer for a buyer — what the checkout would charge. */
  async quote(
    planId: string,
    context: {
      readonly country?: string | undefined;
      readonly platform?: PricePlatform | undefined;
      readonly userId?: string | undefined;
      readonly at?: Date | undefined;
    },
  ): Promise<PriceQuote | null> {
    await this.planOrThrow(planId);
    const at = context.at ?? new Date();
    const platform = context.platform ?? 'web';
    const resolved = await this.pricing.quote(planId, { ...context, platform, at });
    if (resolved === null) return null;
    return {
      planId,
      country: context.country ?? null,
      platform,
      at: at.toISOString(),
      amount: resolved.amount,
      listAmount: resolved.listAmount,
      currency: resolved.currency,
      introAmount: resolved.introAmount,
      introPeriods: resolved.introPeriods,
      priceRowId: resolved.priceRowId,
      priceTest: resolved.priceTest,
    };
  }

  /**
   * Store-price parity of the book itself: for every country the plan is priced
   * in (and anywhere), the web, App Store and Play prices the book would charge
   * a control buyer now, and whether each store price is within
   * `billing.store_price_parity_tolerance_bps` of the web one.
   */
  async parity(planId: string): Promise<PriceParityReport> {
    const plan = await this.planOrThrow(planId);
    const now = await databaseNow(this.dataSource.manager);
    const toleranceBps = await this.config.get('billing.store_price_parity_tolerance_bps', {});
    const rows = await this.prices.find({ where: { planId } });
    const countries = [
      ...new Set([
        ...Object.keys(plan.geoPricingJson),
        ...rows.map((row) => row.country).filter((country): country is string => country !== null),
      ]),
    ].toSorted();

    const priceAt = async (country: string | null, platform: PricePlatform) => {
      const resolved = await this.pricing.quote(planId, {
        country: country ?? undefined,
        platform,
        at: now,
      });
      return resolved === null
        ? null
        : { amount: resolved.listAmount, currency: resolved.currency };
    };

    const report = await Promise.all(
      [null, ...countries].map(async (country) => {
        const [web, apple, google] = await Promise.all(
          PRICE_PLATFORMS.map((platform) => priceAt(country, platform)),
        );
        const within = (store: { amount: number; currency: string } | null) =>
          web == null || store == null ? null : withinParityTolerance(web, store, toleranceBps);
        return {
          country,
          web: web ?? null,
          apple: apple ?? null,
          google: google ?? null,
          appleWithinTolerance: within(apple ?? null),
          googleWithinTolerance: within(google ?? null),
        };
      }),
    );
    return { planId, toleranceBps, rows: report };
  }

  /*
   * ---------------------------------------------------------------- tests
   */

  async listTests(planId?: string): Promise<PriceTest[]> {
    const rows = await this.tests.find({
      where: planId === undefined ? {} : { planId },
      order: { createdAt: 'DESC' },
    });
    return rows.map(toPriceTest);
  }

  async createTest(input: PriceTestInput, actorId: string | null): Promise<PriceTest> {
    await this.planOrThrow(input.planId);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(PriceTestRow);
      if ((await repository.findOne({ where: { key: input.key } })) !== null) {
        throw new PriceBookRejectedError('conflict', 'A price test with that key already exists.');
      }
      const saved = await repository.save(
        repository.create({
          key: input.key,
          planId: input.planId,
          name: input.name,
          status: 'draft',
          variants: [...input.variants],
          createdBy: actorId,
        }),
      );
      const test = toPriceTest(saved);
      await this.audit.record(
        {
          actorId,
          action: PRICE_BOOK_AUDIT_ACTIONS.createTest,
          entityType: PRICE_TEST_AUDIT_ENTITY_TYPE,
          entityId: saved.id,
          before: null,
          after: test,
        },
        manager,
      );
      return test;
    });
  }

  /**
   * Start or end a test. Starting one refuses while another test on the plan is
   * running (`price_tests_one_running` is the guarantee); ending one returns its
   * buyers to the book's control price at once, while the sales it made keep
   * the variant they were sold under.
   */
  async setTestStatus(
    testId: string,
    status: Exclude<PriceTestStatus, 'draft'>,
    actorId: string | null,
  ): Promise<PriceTest> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const now = await databaseNow(manager);
        const repository = manager.getRepository(PriceTestRow);
        const test = await repository.findOne({
          where: { id: testId },
          lock: { mode: 'pessimistic_write' },
        });
        if (test === null) {
          throw new PriceBookRejectedError('not_found', 'There is no such price test.');
        }
        if (!PRICE_TEST_TRANSITIONS[test.status].includes(status)) {
          throw new PriceBookRejectedError(
            'conflict',
            `A ${test.status} price test cannot become ${status}.`,
          );
        }
        const before = toPriceTest(test);
        test.status = status;
        if (status === 'running') test.startedAt = now;
        if (status === 'ended') test.endedAt = now;
        const saved = await repository.save(test);
        const after = toPriceTest(saved);
        await this.audit.record(
          {
            actorId,
            action: PRICE_BOOK_AUDIT_ACTIONS.testStatus,
            entityType: PRICE_TEST_AUDIT_ENTITY_TYPE,
            entityId: test.id,
            before,
            after,
          },
          manager,
        );
        return after;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new PriceBookRejectedError(
          'conflict',
          'Another price test on this plan is running; end it first.',
        );
      }
      throw error;
    }
  }

  private async planOrThrow(planId: string): Promise<Plan> {
    const plan = await this.plans.findOne({ where: { id: planId } });
    if (plan === null) throw new PriceBookRejectedError('not_found', 'There is no such plan.');
    return plan;
  }
}

/** PostgreSQL's `now()` — the instant the trigger compares with. */
async function databaseNow(manager: EntityManager): Promise<Date> {
  const [row] = (await manager.query(`SELECT now() AS now`)) as { now: Date }[];
  return row === undefined ? new Date() : new Date(row.now);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { driverError?: { code?: string } }).driverError?.code === '23505'
  );
}

export function toPriceRow(row: PlanPriceRow): PriceRow {
  return {
    id: row.id,
    planId: row.planId,
    country: row.country,
    platform: row.platform,
    currency: row.currency,
    amount: row.amount,
    intro:
      row.introAmount === null || row.introPeriods === null
        ? null
        : { amount: row.introAmount, periods: row.introPeriods },
    priceTestId: row.priceTestId,
    variant: row.variant,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveUntil: row.effectiveUntil?.toISOString() ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toPriceTest(row: PriceTestRow): PriceTest {
  return {
    id: row.id,
    key: row.key,
    planId: row.planId,
    name: row.name,
    status: row.status,
    variants: row.variants,
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
