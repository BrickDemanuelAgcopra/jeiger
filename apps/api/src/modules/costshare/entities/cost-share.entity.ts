/**
 * `cost_share_schemes`, `event_cost_shares` and `event_state_transitions`
 * (`CS-1`, `CS-2`, `CS-3`, `CS-7`; PDD §5.2), and P46's `proposal_rounds`
 * (`CS-5`). The invariants are the migrations'; see `CreateCostShareTables`
 * and `CreateInvitationsAndProposalRounds`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  CostShareEventType,
  CostShareInput,
  CostShareScheme,
  EstimateLine,
  ProposalRoundKind,
  ProposalRoundStatus,
  RpsPaymentAnswer,
  RpsPaymentQuestionKind,
  TransitionActorKind,
} from '@jeiger/contracts';

@Entity({ name: 'cost_share_schemes' })
export class CostShareSchemeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_type', type: 'text' })
  eventType!: CostShareEventType;

  @Column({ type: 'text' })
  code!: CostShareScheme;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  /** ISO-3166-1 alpha-2. Empty means everywhere. */
  @Column({ name: 'enabled_regions', type: 'text', array: true, default: () => "'{}'" })
  enabledRegions!: string[];

  /** A catalogued feature key asked through `can()`, never a plan (ADR-053 §2). */
  @Column({ name: 'feature_key', type: 'text', nullable: true })
  featureKey!: string | null;

  @Column({ name: 'config_json', type: 'jsonb', default: () => "'{}'::jsonb" })
  configJson!: Record<string, unknown>;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'event_cost_shares' })
export class EventCostShareRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'scheme_id', type: 'uuid' })
  schemeId!: string;

  @Column({ name: 'scheme_code', type: 'text' })
  schemeCode!: CostShareScheme;

  /** `null` exactly under `RPS_CHALLENGE`. */
  @Column({ name: 'organizer_share_pct', type: 'smallint', nullable: true })
  organizerSharePct!: number | null;

  /** `CUSTOM`'s inputs by party; `null` under every other scheme. */
  @Column({ name: 'custom_shares_json', type: 'jsonb', nullable: true })
  customShares!: CostShareInput[] | null;

  /** Minor units. `bigint` comes back from `pg` as a string. */
  @Column({ name: 'computed_cost_minor', type: 'bigint' })
  computedCostMinor!: string;

  @Column({ name: 'override_cost_minor', type: 'bigint', nullable: true })
  overrideCostMinor!: string | null;

  /**
   * TASK-230 (PRD §12 q1343): what the organizer expects to spend beyond the
   * venue and the Theme products, added to the computed total. `null` when
   * none was entered.
   */
  @Column({ name: 'other_cost_minor', type: 'bigint', nullable: true })
  otherCostMinor!: string | null;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'breakdown_json', type: 'jsonb', default: () => "'[]'::jsonb" })
  breakdown!: EstimateLine[];

  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt!: Date;

  /**
   * TASK-143 (PRD §12 q1237). The organizer's planned headcount, themself
   * included, for the per-person estimate before anybody is invited. Never
   * billed: Send splits over the invited list.
   */
  @Column({ name: 'planned_headcount', type: 'smallint', nullable: true })
  plannedHeadcount!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'event_state_transitions' })
export class EventStateTransitionRow {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ type: 'text' })
  subject!: 'event' | 'participant';

  @Column({ name: 'participant_id', type: 'uuid', nullable: true })
  participantId!: string | null;

  @Column({ name: 'from_state', type: 'text' })
  fromState!: string;

  @Column({ name: 'to_state', type: 'text' })
  toState!: string;

  @Column({ type: 'text' })
  trigger!: string;

  @Column({ name: 'actor_kind', type: 'text' })
  actorKind!: TransitionActorKind;

  @Column({ type: 'timestamptz' })
  at!: Date;
}

/**
 * `proposal_rounds` — one counter-proposal and, from P47, its decision and its
 * window (PDD §5.2, §8.2; `ProposalRoundDecisions`).
 */
@Entity({ name: 'proposal_rounds' })
export class ProposalRoundRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'participant_id', type: 'uuid' })
  participantId!: string;

  @Column({ name: 'round_no', type: 'smallint' })
  roundNo!: number;

  @Column({ type: 'text' })
  kind!: ProposalRoundKind;

  @Column({ name: 'proposed_pct', type: 'smallint', nullable: true })
  proposedPct!: number | null;

  @Column({ name: 'proposed_starts_at', type: 'timestamptz', nullable: true })
  proposedStartsAt!: Date | null;

  @Column({ name: 'proposed_venue_id', type: 'uuid', nullable: true })
  proposedVenueId!: string | null;

  @Column({ type: 'text', default: 'pending' })
  status!: ProposalRoundStatus;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  /** When an undecided round lapses (P47). */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * TASK-211 · `RPS-5` (PRD §12 q1338): one question asked after a game — the
 * result asks the loser, a split asks the winner, the outage fallback asks
 * both. The invariants are `CreateRpsPaymentConfirmations`'.
 */
@Entity({ name: 'rps_payment_confirmations' })
export class RpsPaymentConfirmationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** Who was asked. */
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  kind!: RpsPaymentQuestionKind;

  /** Who lost; `null` only for the fallback, where nobody did. */
  @Column({ name: 'loser_user_id', type: 'uuid', nullable: true })
  loserUserId!: string | null;

  /** The loser's share asked about: 100 for the result, 50 for the fallback. */
  @Column({ name: 'loser_pct', type: 'smallint' })
  loserPct!: number;

  @Column({ type: 'text', nullable: true })
  answer!: RpsPaymentAnswer | null;

  @Column({ name: 'asked_at', type: 'timestamptz' })
  askedAt!: Date;

  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true })
  answeredAt!: Date | null;
}
