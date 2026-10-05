/**
 * Attribution and the affiliate commission (TASK-106c · `MON-4`; feature map
 * §39 "affiliate program (commission rules, tracking codes, cookie windows) …
 * fraud checks").
 *
 * ## One decider, applying state
 *
 * A purchase is read through its owner's port (`GIFT_FACTS`) whenever the
 * owner says it changed (`gift.updated`), and the decider applies **what the
 * purchase is now**, not the change it was woken by (the TASK-078 rule):
 *
 * - **paid and standing** → attribute it, once (`UNIQUE (source, source_id)`);
 * - **undone** (refunded, charged back, refunded at expiry) → reverse an
 *   attributed conversion, once (`UNIQUE (conversion_id, kind)`).
 *
 * So order and redelivery stop mattering: a refund that arrives before the
 * payment's event attributes nothing, and a replay changes nothing.
 *
 * ## Attribution
 *
 * The buyer's claimed clicks from the last {@link AFFILIATE_LOOKBACK_DAYS}
 * days go to `affiliateVerdictOf` (contracts): the last click covering the
 * purchase inside its window decides, refused when its partner is not active,
 * when the buyer is the partner, or when the purchase came faster than
 * `affiliates.min_seconds_to_convert`. A refused conversion is recorded for
 * the fraud review and earns nothing.
 *
 * ## The commission
 *
 * `affiliate_commission` is resolved through `FEE_ENGINE` with the **partner as
 * `partner_id`**, the purchase's region and its instant, and the row's terms
 * are **fixed on the conversion** (the TASK-106a rule): no row, or a row in
 * another currency, fixes it unpriced for good. The commission is capped at the
 * purchase and accrued as one entry; a reversal appends one entry for the net.
 * No money moves here — paying it out is TASK-106i.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  affiliateCommissionOf,
  affiliateNetOf,
  affiliateVerdictOf,
  referralFeeTermsOf,
  type AdminAffiliateConversion,
  type AffiliateConversion,
  type AffiliateConversionState,
  type AffiliateFeeTerms,
  type AffiliatePartnerFacts,
  type AffiliateTouch,
  type DomainEventEnvelope,
} from '@jeiger/contracts';

import {
  GIFT_FACTS,
  type GiftFacts,
  type GiftFactsPort,
} from '../../commerce/gifts/gift-facts.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { FEE_ENGINE, FeeCurrencyMismatchError, type FeeEnginePort } from '../fees/fee.port.js';
import { AffiliateClicksService } from './affiliate-clicks.service.js';
import { AFFILIATE_LOOKBACK_DAYS } from './affiliates.constants.js';
import { AffiliatesStore, type ConversionRow, type EntryRow } from './affiliates.store.js';
import { AffiliateRejectedError } from './affiliates.types.js';

const DAY_MS = 86_400_000;

export type GiftReconciliation =
  | { readonly outcome: 'attributed' | 'refused' | 'reversed'; readonly conversionId: string }
  | {
      readonly outcome: 'ignored';
      readonly why:
        | 'unknown_gift'
        | 'not_paid'
        | 'no_buyer'
        | 'switched_off'
        | 'no_click'
        | 'already_recorded'
        | 'nothing_to_reverse';
    };

type Payload = Record<string, unknown>;

@Injectable()
export class AffiliateConversionsService {
  private readonly logger = new Logger(AffiliateConversionsService.name);

  constructor(
    private readonly store: AffiliatesStore,
    private readonly clicks: AffiliateClicksService,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(GIFT_FACTS) private readonly gifts: GiftFactsPort,
  ) {}

  /** `gift.updated` → the gift's state applied. */
  async onGiftEvent(envelope: DomainEventEnvelope): Promise<GiftReconciliation> {
    const giftId = (envelope.payload as Payload | undefined)?.['giftId'];
    if (typeof giftId !== 'string') return { outcome: 'ignored', why: 'unknown_gift' };
    return this.reconcileGift(giftId);
  }

  async reconcileGift(giftId: string, now = new Date()): Promise<GiftReconciliation> {
    const facts = await this.gifts.factsOf(giftId);
    if (facts === null) return { outcome: 'ignored', why: 'unknown_gift' };
    if (facts.paidAt === null) return { outcome: 'ignored', why: 'not_paid' };
    return facts.moneyReturned ? this.reverse(facts, now) : this.attribute(facts);
  }

  /* ------------------------------------------------------------- attribution */

  private async attribute(facts: GiftFacts): Promise<GiftReconciliation> {
    const paidAt = facts.paidAt as Date;
    if (facts.buyerUserId === null) return { outcome: 'ignored', why: 'no_buyer' };
    if ((await this.store.conversionBySource('gift', facts.giftId)) !== null) {
      return { outcome: 'ignored', why: 'already_recorded' };
    }
    // Attributing begins an obligation: asked of the flag at the act.
    if (!(await this.flags.isOn('affiliates', { country: facts.region ?? undefined }))) {
      return { outcome: 'ignored', why: 'switched_off' };
    }

    const claimed = await this.store.touchesOf(
      facts.buyerUserId,
      new Date(paidAt.getTime() - AFFILIATE_LOOKBACK_DAYS * DAY_MS),
      paidAt,
    );
    if (claimed.length === 0) return { outcome: 'ignored', why: 'no_click' };
    const linkOf = new Map(claimed.map((row) => [row.id, row.linkId]));
    const touches: AffiliateTouch[] = claimed.map((row) => ({
      clickId: row.id,
      partnerId: row.partnerId,
      targetKind: row.targetKind,
      targetId: row.targetId,
      clickedAt: row.clickedAt,
      expiresAt: row.expiresAt,
      invalidReason: row.invalidReason,
    }));
    const partners = await this.store.partnersByIds([...new Set(touches.map((t) => t.partnerId))]);
    const partnerFacts: ReadonlyMap<string, AffiliatePartnerFacts> = new Map(
      partners.map((p) => [p.id, { state: p.state, businessId: p.businessId, userId: p.userId }]),
    );
    const [scopes, minSeconds] = await Promise.all([
      this.clicks.businessScopesOf(facts.buyerUserId),
      this.config.get('affiliates.min_seconds_to_convert'),
    ]);
    const verdict = affiliateVerdictOf({
      touches,
      subject: {
        buyerUserId: facts.buyerUserId,
        productId: facts.productId,
        businessId: facts.businessId,
        occurredAt: paidAt,
      },
      partnerOf: (id) => partnerFacts.get(id),
      buyerBusinessScopes: scopes,
      minSecondsToConvert: minSeconds,
    });
    if (verdict.kind === 'none') return { outcome: 'ignored', why: 'no_click' };

    // The fee is resolved before the transaction (P60), only for an attribution.
    const terms =
      verdict.kind === 'attributed'
        ? await this.termsFor(facts, verdict.touch.partnerId, paidAt)
        : null;
    const commission = affiliateCommissionOf(terms, facts.amountMinor);

    const linkId = linkOf.get(verdict.touch.clickId);
    if (linkId === undefined) return { outcome: 'ignored', why: 'no_click' };
    const recorded = await this.store.transaction(async (manager) => {
      const row = await this.store.insertConversion(manager, {
        source: 'gift',
        sourceId: facts.giftId,
        clickId: verdict.touch.clickId,
        linkId,
        partnerId: verdict.touch.partnerId,
        buyerUserId: facts.buyerUserId,
        targetKind: verdict.touch.targetKind,
        productId: facts.productId,
        businessId: facts.businessId,
        region: facts.region,
        amountMinor: facts.amountMinor,
        currency: facts.currency,
        clickedAt: verdict.touch.clickedAt,
        occurredAt: paidAt,
        state: verdict.kind,
        refusalReason: verdict.kind === 'refused' ? verdict.reason : null,
        feeTerms: terms,
      });
      if (row === null) return null;
      if (row.state === 'attributed' && commission > 0) {
        await this.store.insertEntry(manager, {
          conversionId: row.id,
          partnerId: row.partnerId,
          kind: 'accrual',
          amountMinor: commission,
          currency: row.currency,
          feeScheduleId: terms?.feeScheduleId ?? null,
        });
      }
      return row;
    });
    if (recorded === null) return { outcome: 'ignored', why: 'already_recorded' };
    if (recorded.state === 'refused') {
      this.logger.log(
        `gift ${facts.giftId}: affiliate click refused (${recorded.refusalReason ?? 'unknown'})`,
      );
    }
    return {
      outcome: recorded.state === 'refused' ? 'refused' : 'attributed',
      conversionId: recorded.id,
    };
  }

  /* ---------------------------------------------------------------- reversal */

  /**
   * The purchase was undone: an attributed conversion becomes `reversed` and
   * one entry takes back what it accrued. Never gated by the flag — a switch
   * turned off must not leave a commission standing on a refunded purchase.
   */
  private async reverse(facts: GiftFacts, now: Date): Promise<GiftReconciliation> {
    const reversed = await this.store.transaction(async (manager) => {
      const row = await this.store.conversionBySource('gift', facts.giftId, manager, true);
      if (row?.state !== 'attributed') return null;
      const moved = await this.store.reverseConversion(manager, row.id, now);
      const net = affiliateNetOf(await this.store.entriesOf([row.id], manager));
      if (net > 0) {
        await this.store.insertEntry(manager, {
          conversionId: row.id,
          partnerId: row.partnerId,
          kind: 'reversal',
          amountMinor: net,
          currency: row.currency,
          feeScheduleId: row.feeTerms?.feeScheduleId ?? null,
        });
      }
      return moved;
    });
    return reversed === null
      ? { outcome: 'ignored', why: 'nothing_to_reverse' }
      : { outcome: 'reversed', conversionId: reversed.id };
  }

  /* ------------------------------------------------------------------- reads */

  async ofPartner(
    partnerId: string,
    page: { readonly after: string | null; readonly limit: number },
  ): Promise<{ items: AffiliateConversion[]; nextAfter: string | null }> {
    const { rows, entries, nextAfter } = await this.page({ partnerId, state: null, ...page });
    return { items: rows.map((row) => conversionView(row, entries)), nextAfter };
  }

  async list(filter: {
    readonly partnerId: string | null;
    readonly state: AffiliateConversionState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: AdminAffiliateConversion[]; nextAfter: string | null }> {
    const { rows, entries, nextAfter } = await this.page(filter);
    return { items: rows.map((row) => adminConversionView(row, entries)), nextAfter };
  }

  async get(conversionId: string): Promise<AdminAffiliateConversion> {
    const row = await this.store.conversion(conversionId);
    if (row === null) throw new AffiliateRejectedError('not_found', 'No such conversion.');
    return adminConversionView(row, await this.store.entriesOf([row.id]));
  }

  /* ----------------------------------------------------------------- helpers */

  /**
   * The terms an attribution fixes. No row (unpriced) and a row in another
   * currency both fix *no* terms — the fee engine's fail-open posture; the
   * second is logged as the configuration error it is.
   */
  private async termsFor(
    facts: GiftFacts,
    partnerId: string,
    at: Date,
  ): Promise<AffiliateFeeTerms | null> {
    try {
      const resolved = await this.fees.resolveFee(
        {
          stream: 'affiliate_commission',
          region: facts.region ?? undefined,
          partnerId,
          at,
        },
        facts.amountMinor,
        facts.currency,
      );
      return resolved.row === null ? null : referralFeeTermsOf(resolved.row);
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        this.logger.error(
          `gift ${facts.giftId}: ${error.message} — the conversion is fixed unpriced`,
        );
        return null;
      }
      throw error;
    }
  }

  private async page(filter: {
    readonly partnerId: string | null;
    readonly state: AffiliateConversionState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ rows: ConversionRow[]; entries: EntryRow[]; nextAfter: string | null }> {
    const rows = await this.store.conversions({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      rows: page,
      entries: await this.store.entriesOf(page.map((row) => row.id)),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}

export function conversionView(
  row: ConversionRow,
  entries: readonly EntryRow[],
): AffiliateConversion {
  const own = entries.filter((entry) => entry.conversionId === row.id);
  return {
    id: row.id,
    partnerId: row.partnerId,
    linkId: row.linkId,
    source: row.source,
    targetKind: row.targetKind,
    productId: row.productId,
    businessId: row.businessId,
    region: row.region,
    amountMinor: row.amountMinor,
    currency: row.currency,
    state: row.state,
    refusalReason: row.refusalReason,
    commissionMinor: affiliateNetOf(own),
    priced: row.feeTerms !== null,
    clickedAt: row.clickedAt.toISOString(),
    occurredAt: row.occurredAt.toISOString(),
    entries: own.map((entry) => ({
      kind: entry.kind,
      amountMinor: entry.amountMinor,
      currency: entry.currency,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
}

export function adminConversionView(
  row: ConversionRow,
  entries: readonly EntryRow[],
): AdminAffiliateConversion {
  return {
    ...conversionView(row, entries),
    sourceId: row.sourceId,
    clickId: row.clickId,
    buyerUserId: row.buyerUserId,
  };
}
