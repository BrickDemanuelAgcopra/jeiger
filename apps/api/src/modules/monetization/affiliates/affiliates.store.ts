/**
 * Every read and write of the partner registry and affiliate attribution's six
 * tables (TASK-106c · `MON-4`). Nothing outside `affiliates/` calls it.
 *
 * Parameterised SQL, the partners store's reasoning: small rows, and the writes
 * that matter are single statements whose guards are the rules. Every
 * `UPDATE … RETURNING` goes through a CTE, because `manager.query` answers
 * `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  AffiliateAttributionModel,
  AffiliateClickInvalidReason,
  AffiliateClickSurface,
  AffiliateConversionSource,
  AffiliateConversionState,
  AffiliateEntryKind,
  AffiliateFeeTerms,
  AffiliateRefusalReason,
  AffiliateTargetKind,
  PartnerContractState,
  PartnerKind,
  PartnerState,
} from '@jeiger/contracts';

export interface PartnerRow {
  readonly id: string;
  readonly kind: PartnerKind;
  readonly name: string;
  readonly country: string;
  readonly businessId: string | null;
  readonly userId: string | null;
  readonly website: string | null;
  readonly notes: string | null;
  readonly state: PartnerState;
  readonly stateReason: string | null;
  /** TASK-106i · the ordering provider an integration partner is. */
  readonly orderingProvider: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ContractRow {
  readonly id: string;
  readonly partnerId: string;
  readonly state: PartnerContractState;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly cookieWindowDays: number;
  readonly attributionModel: AffiliateAttributionModel;
  readonly terms: string | null;
  readonly activatedAt: Date | null;
  readonly endedAt: Date | null;
  readonly createdAt: Date;
}

export interface LinkRow {
  readonly id: string;
  readonly partnerId: string;
  readonly code: string;
  readonly targetKind: AffiliateTargetKind;
  readonly targetId: string;
  readonly businessId: string;
  readonly label: string | null;
  readonly createdAt: Date;
  readonly disabledAt: Date | null;
}

export interface ClickRow {
  readonly id: string;
  readonly linkId: string;
  readonly partnerId: string;
  readonly surface: AffiliateClickSurface;
  readonly clickedAt: Date;
  readonly expiresAt: Date;
  readonly invalidReason: AffiliateClickInvalidReason | null;
  readonly userId: string | null;
  readonly claimedAt: Date | null;
}

/** A claimed click with its link's target — what the attribution rule reads. */
export interface TouchRow extends ClickRow {
  readonly targetKind: AffiliateTargetKind;
  readonly targetId: string;
}

export interface ConversionRow {
  readonly id: string;
  readonly source: AffiliateConversionSource;
  readonly sourceId: string;
  readonly clickId: string;
  readonly linkId: string;
  readonly partnerId: string;
  readonly buyerUserId: string | null;
  readonly targetKind: AffiliateTargetKind;
  readonly productId: string | null;
  readonly businessId: string;
  readonly region: string | null;
  readonly amountMinor: number;
  readonly currency: string;
  readonly clickedAt: Date;
  readonly occurredAt: Date;
  readonly state: AffiliateConversionState;
  readonly refusalReason: AffiliateRefusalReason | null;
  readonly feeTerms: AffiliateFeeTerms | null;
  readonly reversedAt: Date | null;
}

export interface EntryRow {
  readonly id: string;
  readonly conversionId: string;
  readonly partnerId: string;
  readonly kind: AffiliateEntryKind;
  readonly amountMinor: number;
  readonly currency: string;
  readonly feeScheduleId: string | null;
  readonly createdAt: Date;
}

/** One live partner per business, and per account. */
export const ONE_LIVE_PARTNER_CONSTRAINTS = [
  'partners_one_live_business',
  'partners_one_live_user',
] as const;
/** One active contract per partner. */
export const ONE_ACTIVE_CONTRACT = 'partner_contracts_one_active';
/** TASK-106i · one live partner per ordering provider. */
export const ONE_LIVE_ORDERING_PROVIDER = 'partners_one_live_ordering_provider';
/** A tracking code is unique. */
export const LINK_CODE_CONSTRAINT = 'affiliate_links_code_unique';

const PARTNER_COLUMNS = `id, kind, name, country, business_id, user_id, website, notes, state,
  state_reason, ordering_provider, created_at, updated_at`;
const CONTRACT_COLUMNS = `id, partner_id, state, starts_at, ends_at, cookie_window_days,
  attribution_model, terms, activated_at, ended_at, created_at`;
const LINK_COLUMNS = `id, partner_id, code, target_kind, target_id, business_id, label, created_at,
  disabled_at`;
const CLICK_COLUMNS = `id, link_id, partner_id, surface, clicked_at, expires_at, invalid_reason,
  user_id, claimed_at`;
const CONVERSION_COLUMNS = `id, source, source_id, click_id, link_id, partner_id, buyer_user_id,
  target_kind, product_id, business_id, region, amount_minor, currency, clicked_at, occurred_at,
  state, refusal_reason, fee_terms_json, reversed_at`;
const ENTRY_COLUMNS = `id, conversion_id, partner_id, kind, amount_minor, currency, fee_schedule_id,
  created_at`;

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toPartner(raw: Raw): PartnerRow {
  return {
    id: String(raw.id),
    kind: raw.kind as PartnerKind,
    name: String(raw.name),
    country: String(raw.country),
    businessId: textOrNull(raw.business_id),
    userId: textOrNull(raw.user_id),
    website: textOrNull(raw.website),
    notes: textOrNull(raw.notes),
    state: raw.state as PartnerState,
    stateReason: textOrNull(raw.state_reason),
    orderingProvider: textOrNull(raw.ordering_provider),
    createdAt: date(raw.created_at),
    updatedAt: date(raw.updated_at),
  };
}

function toContract(raw: Raw): ContractRow {
  return {
    id: String(raw.id),
    partnerId: String(raw.partner_id),
    state: raw.state as PartnerContractState,
    startsAt: date(raw.starts_at),
    endsAt: dateOrNull(raw.ends_at),
    cookieWindowDays: Number(raw.cookie_window_days),
    attributionModel: raw.attribution_model as AffiliateAttributionModel,
    terms: textOrNull(raw.terms),
    activatedAt: dateOrNull(raw.activated_at),
    endedAt: dateOrNull(raw.ended_at),
    createdAt: date(raw.created_at),
  };
}

function toLink(raw: Raw): LinkRow {
  return {
    id: String(raw.id),
    partnerId: String(raw.partner_id),
    code: String(raw.code),
    targetKind: raw.target_kind as AffiliateTargetKind,
    targetId: String(raw.target_id),
    businessId: String(raw.business_id),
    label: textOrNull(raw.label),
    createdAt: date(raw.created_at),
    disabledAt: dateOrNull(raw.disabled_at),
  };
}

function toClick(raw: Raw): ClickRow {
  return {
    id: String(raw.id),
    linkId: String(raw.link_id),
    partnerId: String(raw.partner_id),
    surface: raw.surface as AffiliateClickSurface,
    clickedAt: date(raw.clicked_at),
    expiresAt: date(raw.expires_at),
    invalidReason: (raw.invalid_reason ?? null) as AffiliateClickInvalidReason | null,
    userId: textOrNull(raw.user_id),
    claimedAt: dateOrNull(raw.claimed_at),
  };
}

function toConversion(raw: Raw): ConversionRow {
  return {
    id: String(raw.id),
    source: raw.source as AffiliateConversionSource,
    sourceId: String(raw.source_id),
    clickId: String(raw.click_id),
    linkId: String(raw.link_id),
    partnerId: String(raw.partner_id),
    buyerUserId: textOrNull(raw.buyer_user_id),
    targetKind: raw.target_kind as AffiliateTargetKind,
    productId: textOrNull(raw.product_id),
    businessId: String(raw.business_id),
    region: textOrNull(raw.region),
    // `bigint` arrives as a string; every amount here is far below 2^53.
    amountMinor: Number(raw.amount_minor),
    currency: String(raw.currency),
    clickedAt: date(raw.clicked_at),
    occurredAt: date(raw.occurred_at),
    state: raw.state as AffiliateConversionState,
    refusalReason: (raw.refusal_reason ?? null) as AffiliateRefusalReason | null,
    feeTerms: (raw.fee_terms_json ?? null) as AffiliateFeeTerms | null,
    reversedAt: dateOrNull(raw.reversed_at),
  };
}

function toEntry(raw: Raw): EntryRow {
  return {
    id: String(raw.id),
    conversionId: String(raw.conversion_id),
    partnerId: String(raw.partner_id),
    kind: raw.kind as AffiliateEntryKind,
    amountMinor: Number(raw.amount_minor),
    currency: String(raw.currency),
    feeScheduleId: textOrNull(raw.fee_schedule_id),
    createdAt: date(raw.created_at),
  };
}

@Injectable()
export class AffiliatesStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ---------------------------------------------------------------- partners */

  async partner(id: string, manager?: EntityManager, lock = false): Promise<PartnerRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${PARTNER_COLUMNS} FROM partners WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toPartner(rows[0]);
  }

  async partnersByIds(ids: readonly string[]): Promise<PartnerRow[]> {
    if (ids.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PARTNER_COLUMNS} FROM partners WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    return rows.map(toPartner);
  }

  /** The business's live partner (anything but terminated), if it is one. */
  async livePartnerOfBusiness(businessId: string): Promise<PartnerRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PARTNER_COLUMNS} FROM partners
        WHERE business_id = $1 AND state <> 'terminated'`,
      [businessId],
    );
    return rows[0] === undefined ? null : toPartner(rows[0]);
  }

  /** TASK-106i · the live partner that is this ordering provider, if any. */
  async livePartnerOfOrderingProvider(provider: string): Promise<PartnerRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PARTNER_COLUMNS} FROM partners
        WHERE ordering_provider = $1 AND state <> 'terminated'`,
      [provider],
    );
    return rows[0] === undefined ? null : toPartner(rows[0]);
  }

  async partners(filter: {
    readonly state: PartnerState | null;
    readonly kind: PartnerKind | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<PartnerRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PARTNER_COLUMNS} FROM partners
        WHERE ($1::text IS NULL OR state = $1)
          AND ($2::text IS NULL OR kind = $2)
          AND ($3::uuid IS NULL OR id < $3)
        ORDER BY id DESC
        LIMIT $4`,
      [filter.state, filter.kind, filter.after, filter.limit],
    );
    return rows.map(toPartner);
  }

  async insertPartner(
    manager: EntityManager,
    input: {
      readonly kind: PartnerKind;
      readonly name: string;
      readonly country: string;
      readonly businessId: string | null;
      readonly userId: string | null;
      readonly website: string | null;
      readonly notes: string | null;
      readonly orderingProvider: string | null;
      readonly createdBy: string;
    },
  ): Promise<PartnerRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO partners
         (kind, name, country, business_id, user_id, website, notes, ordering_provider, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${PARTNER_COLUMNS}`,
      [
        input.kind,
        input.name,
        input.country,
        input.businessId,
        input.userId,
        input.website,
        input.notes,
        input.orderingProvider,
        input.createdBy,
      ],
    );
    return toPartner(rows[0] as Raw);
  }

  async updatePartner(
    manager: EntityManager,
    id: string,
    input: {
      readonly name: string;
      readonly website: string | null;
      readonly notes: string | null;
      readonly orderingProvider: string | null;
    },
  ): Promise<PartnerRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE partners SET name = $2, website = $3, notes = $4, ordering_provider = $5,
                updated_at = now()
          WHERE id = $1 RETURNING ${PARTNER_COLUMNS})
       SELECT * FROM updated`,
      [id, input.name, input.website, input.notes, input.orderingProvider],
    );
    return toPartner(rows[0] as Raw);
  }

  async setPartnerState(
    manager: EntityManager,
    id: string,
    state: PartnerState,
    reason: string | null,
  ): Promise<PartnerRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE partners SET state = $2, state_reason = $3, updated_at = now()
          WHERE id = $1 RETURNING ${PARTNER_COLUMNS})
       SELECT * FROM updated`,
      [id, state, reason],
    );
    return toPartner(rows[0] as Raw);
  }

  /* --------------------------------------------------------------- contracts */

  async contract(id: string, manager?: EntityManager, lock = false): Promise<ContractRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${CONTRACT_COLUMNS} FROM partner_contracts WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toContract(rows[0]);
  }

  async contractsOf(partnerId: string): Promise<ContractRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CONTRACT_COLUMNS} FROM partner_contracts
        WHERE partner_id = $1 ORDER BY created_at DESC, id DESC`,
      [partnerId],
    );
    return rows.map(toContract);
  }

  /** Each partner's active contract, if it has one. */
  async activeContractsOf(
    partnerIds: readonly string[],
    manager?: EntityManager,
  ): Promise<ContractRow[]> {
    if (partnerIds.length === 0) return [];
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${CONTRACT_COLUMNS} FROM partner_contracts
        WHERE partner_id = ANY($1::uuid[]) AND state = 'active'`,
      [partnerIds],
    );
    return rows.map(toContract);
  }

  async insertContract(
    manager: EntityManager,
    input: {
      readonly partnerId: string;
      readonly startsAt: Date;
      readonly endsAt: Date | null;
      readonly cookieWindowDays: number;
      readonly attributionModel: AffiliateAttributionModel;
      readonly terms: string | null;
      readonly createdBy: string;
    },
  ): Promise<ContractRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO partner_contracts
         (partner_id, starts_at, ends_at, cookie_window_days, attribution_model, terms, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${CONTRACT_COLUMNS}`,
      [
        input.partnerId,
        input.startsAt,
        input.endsAt,
        input.cookieWindowDays,
        input.attributionModel,
        input.terms,
        input.createdBy,
      ],
    );
    return toContract(rows[0] as Raw);
  }

  async setContractState(
    manager: EntityManager,
    id: string,
    state: PartnerContractState,
    at: Date,
  ): Promise<ContractRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE partner_contracts
            SET state = $2,
                activated_at = CASE WHEN $2 = 'active' THEN $3 ELSE activated_at END,
                ended_at = CASE WHEN $2 = 'ended' THEN $3 ELSE ended_at END
          WHERE id = $1 RETURNING ${CONTRACT_COLUMNS})
       SELECT * FROM updated`,
      [id, state, at],
    );
    return toContract(rows[0] as Raw);
  }

  /* ------------------------------------------------------------------- links */

  async link(id: string, manager?: EntityManager, lock = false): Promise<LinkRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${LINK_COLUMNS} FROM affiliate_links WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toLink(rows[0]);
  }

  async linkByCode(code: string): Promise<LinkRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${LINK_COLUMNS} FROM affiliate_links WHERE code = $1`,
      [code],
    );
    return rows[0] === undefined ? null : toLink(rows[0]);
  }

  async links(filter: {
    readonly partnerId: string;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<LinkRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${LINK_COLUMNS} FROM affiliate_links
        WHERE partner_id = $1 AND ($2::uuid IS NULL OR id < $2)
        ORDER BY id DESC
        LIMIT $3`,
      [filter.partnerId, filter.after, filter.limit],
    );
    return rows.map(toLink);
  }

  async insertLink(
    manager: EntityManager,
    input: {
      readonly partnerId: string;
      readonly code: string;
      readonly targetKind: AffiliateTargetKind;
      readonly targetId: string;
      readonly businessId: string;
      readonly label: string | null;
      readonly createdBy: string;
    },
  ): Promise<LinkRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO affiliate_links
         (partner_id, code, target_kind, target_id, business_id, label, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${LINK_COLUMNS}`,
      [
        input.partnerId,
        input.code,
        input.targetKind,
        input.targetId,
        input.businessId,
        input.label,
        input.createdBy,
      ],
    );
    return toLink(rows[0] as Raw);
  }

  /** Disable a live link; `null` when it was already disabled (nothing changes twice). */
  async disableLink(manager: EntityManager, id: string, at: Date): Promise<LinkRow | null> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE affiliate_links SET disabled_at = $2
          WHERE id = $1 AND disabled_at IS NULL RETURNING ${LINK_COLUMNS})
       SELECT * FROM updated`,
      [id, at],
    );
    return rows[0] === undefined ? null : toLink(rows[0]);
  }

  /* ------------------------------------------------------------------ clicks */

  async insertClick(input: {
    readonly linkId: string;
    readonly partnerId: string;
    readonly surface: AffiliateClickSurface;
    readonly clickedAt: Date;
    readonly expiresAt: Date;
    readonly invalidReason: AffiliateClickInvalidReason | null;
  }): Promise<ClickRow> {
    const rows: Raw[] = await this.dataSource.query(
      `INSERT INTO affiliate_clicks
         (link_id, partner_id, surface, clicked_at, expires_at, invalid_reason)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${CLICK_COLUMNS}`,
      [
        input.linkId,
        input.partnerId,
        input.surface,
        input.clickedAt,
        input.expiresAt,
        input.invalidReason,
      ],
    );
    return toClick(rows[0] as Raw);
  }

  async click(id: string): Promise<ClickRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CLICK_COLUMNS} FROM affiliate_clicks WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toClick(rows[0]);
  }

  /**
   * Bind an unclaimed click whose window is still open to an account — the
   * first claim wins, and a click claimed by a partner's own people is marked
   * invalid in the same statement. `null` when nothing was bound.
   */
  async claimClick(input: {
    readonly id: string;
    readonly userId: string;
    readonly at: Date;
    readonly invalidReason: AffiliateClickInvalidReason | null;
  }): Promise<ClickRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH updated AS (
         UPDATE affiliate_clicks
            SET user_id = $2, claimed_at = $3, invalid_reason = COALESCE(invalid_reason, $4)
          WHERE id = $1 AND user_id IS NULL AND claimed_at IS NULL AND expires_at > $3
          RETURNING ${CLICK_COLUMNS})
       SELECT * FROM updated`,
      [input.id, input.userId, input.at, input.invalidReason],
    );
    return rows[0] === undefined ? null : toClick(rows[0]);
  }

  /**
   * The clicks an account claimed that were made in `[from, to]` and claimed
   * by `to`, with their links' targets.
   */
  async touchesOf(userId: string, from: Date, to: Date): Promise<TouchRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT c.id, c.link_id, c.partner_id, c.surface, c.clicked_at, c.expires_at,
              c.invalid_reason, c.user_id, c.claimed_at, l.target_kind, l.target_id
         FROM affiliate_clicks c
         JOIN affiliate_links l ON l.id = c.link_id
        WHERE c.user_id = $1 AND c.clicked_at BETWEEN $2 AND $3
          -- Claimed no later than the purchase: signing in after paying cannot
          -- bring an old click forward (PRD §12 q1115).
          AND c.claimed_at <= $3
        ORDER BY c.clicked_at DESC, c.id DESC
        LIMIT 500`,
      [userId, from, to],
    );
    return rows.map((raw) =>
      Object.assign(toClick(raw), {
        targetKind: raw.target_kind as AffiliateTargetKind,
        targetId: String(raw.target_id),
      }),
    );
  }

  /* ------------------------------------------------------------- conversions */

  async conversionBySource(
    source: AffiliateConversionSource,
    sourceId: string,
    manager?: EntityManager,
    lock = false,
  ): Promise<ConversionRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${CONVERSION_COLUMNS} FROM affiliate_conversions
        WHERE source = $1 AND source_id = $2${lock ? ' FOR UPDATE' : ''}`,
      [source, sourceId],
    );
    return rows[0] === undefined ? null : toConversion(rows[0]);
  }

  async conversion(id: string): Promise<ConversionRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CONVERSION_COLUMNS} FROM affiliate_conversions WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toConversion(rows[0]);
  }

  async conversions(filter: {
    readonly partnerId: string | null;
    readonly state: AffiliateConversionState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<ConversionRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CONVERSION_COLUMNS} FROM affiliate_conversions
        WHERE ($1::uuid IS NULL OR partner_id = $1)
          AND ($2::text IS NULL OR state = $2)
          AND ($3::uuid IS NULL OR id < $3)
        ORDER BY id DESC
        LIMIT $4`,
      [filter.partnerId, filter.state, filter.after, filter.limit],
    );
    return rows.map(toConversion);
  }

  /**
   * Record a conversion. `ON CONFLICT (source, source_id) DO NOTHING`: a
   * purchase is attributed once, whichever delivery wins; `null` says it lost.
   */
  async insertConversion(
    manager: EntityManager,
    input: Omit<ConversionRow, 'id' | 'reversedAt'>,
  ): Promise<ConversionRow | null> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO affiliate_conversions
         (source, source_id, click_id, link_id, partner_id, buyer_user_id, target_kind, product_id,
          business_id, region, amount_minor, currency, clicked_at, occurred_at, state,
          refusal_reason, fee_terms_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       ON CONFLICT ON CONSTRAINT affiliate_conversions_source_unique DO NOTHING
       RETURNING ${CONVERSION_COLUMNS}`,
      [
        input.source,
        input.sourceId,
        input.clickId,
        input.linkId,
        input.partnerId,
        input.buyerUserId,
        input.targetKind,
        input.productId,
        input.businessId,
        input.region,
        input.amountMinor,
        input.currency,
        input.clickedAt,
        input.occurredAt,
        input.state,
        input.refusalReason,
        input.feeTerms === null ? null : JSON.stringify(input.feeTerms),
      ],
    );
    return rows[0] === undefined ? null : toConversion(rows[0]);
  }

  async reverseConversion(manager: EntityManager, id: string, at: Date): Promise<ConversionRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE affiliate_conversions SET state = 'reversed', reversed_at = $2
          WHERE id = $1 RETURNING ${CONVERSION_COLUMNS})
       SELECT * FROM updated`,
      [id, at],
    );
    return toConversion(rows[0] as Raw);
  }

  async entriesOf(conversionIds: readonly string[], manager?: EntityManager): Promise<EntryRow[]> {
    if (conversionIds.length === 0) return [];
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${ENTRY_COLUMNS} FROM affiliate_commission_entries
        WHERE conversion_id = ANY($1::uuid[]) ORDER BY created_at, id`,
      [conversionIds],
    );
    return rows.map(toEntry);
  }

  async insertEntry(
    manager: EntityManager,
    input: {
      readonly conversionId: string;
      readonly partnerId: string;
      readonly kind: AffiliateEntryKind;
      readonly amountMinor: number;
      readonly currency: string;
      readonly feeScheduleId: string | null;
    },
  ): Promise<void> {
    await manager.query(
      `INSERT INTO affiliate_commission_entries
         (conversion_id, partner_id, kind, amount_minor, currency, fee_schedule_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        input.conversionId,
        input.partnerId,
        input.kind,
        input.amountMinor,
        input.currency,
        input.feeScheduleId,
      ],
    );
  }

  /* ------------------------------------------------------------- data rights */

  /**
   * Detach an erased account. Clicks and conversions keep their rows (the
   * commission is the partner's, not the buyer's) without saying whose they
   * were; a partner that **is** the account loses the pointer and, when it is
   * no business too, is terminated.
   */
  async detachAccount(
    userId: string,
  ): Promise<{ clicks: number; conversions: number; partners: number }> {
    return this.dataSource.transaction(async (manager) => {
      const count = async (sql: string): Promise<number> => {
        const rows: Raw[] = await manager.query(sql, [userId]);
        return Number(rows[0]?.n ?? 0);
      };
      const clicks = await count(
        `WITH updated AS (UPDATE affiliate_clicks SET user_id = NULL WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM updated`,
      );
      const conversions = await count(
        `WITH updated AS (
           UPDATE affiliate_conversions SET buyer_user_id = NULL WHERE buyer_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM updated`,
      );
      const partners = await count(
        // A partner that was only this account can never be paid again: it ends.
        `WITH updated AS (
           UPDATE partners
              SET user_id = NULL,
                  state = CASE WHEN business_id IS NULL THEN 'terminated' ELSE state END,
                  state_reason = CASE WHEN business_id IS NULL
                                      THEN 'The partner''s account was erased.'
                                      ELSE state_reason END,
                  updated_at = now()
            WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM updated`,
      );
      await manager.query(`UPDATE partners SET created_by = NULL WHERE created_by = $1`, [userId]);
      await manager.query(`UPDATE affiliate_links SET created_by = NULL WHERE created_by = $1`, [
        userId,
      ]);
      await manager.query(`UPDATE partner_contracts SET created_by = NULL WHERE created_by = $1`, [
        userId,
      ]);
      return { clicks, conversions, partners };
    });
  }

  async ofAccount(userId: string): Promise<{
    clicks: { id: string; clickedAt: Date; claimedAt: Date | null }[];
    conversions: { id: string; occurredAt: Date }[];
    partners: { id: string; name: string }[];
  }> {
    const [clicks, conversions, partners]: [Raw[], Raw[], Raw[]] = await Promise.all([
      this.dataSource.query(
        `SELECT id, clicked_at, claimed_at FROM affiliate_clicks WHERE user_id = $1 ORDER BY clicked_at`,
        [userId],
      ),
      this.dataSource.query(
        `SELECT id, occurred_at FROM affiliate_conversions WHERE buyer_user_id = $1 ORDER BY occurred_at`,
        [userId],
      ),
      this.dataSource.query(`SELECT id, name FROM partners WHERE user_id = $1 ORDER BY id`, [
        userId,
      ]),
    ]);
    return {
      clicks: clicks.map((row) => ({
        id: String(row.id),
        clickedAt: date(row.clicked_at),
        claimedAt: dateOrNull(row.claimed_at),
      })),
      conversions: conversions.map((row) => ({
        id: String(row.id),
        occurredAt: date(row.occurred_at),
      })),
      partners: partners.map((row) => ({ id: String(row.id), name: String(row.name) })),
    };
  }
}
