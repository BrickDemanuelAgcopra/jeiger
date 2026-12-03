/**
 * `business_submissions` — the whole of feature map §8 in one queue (`BIZ-2`,
 * `BIZ-7`).
 *
 * §8 lists four rows: add-a-business, claim and ownership transfer, duplicate
 * and edit reports, major change/rebrand/relocation. Three of those four are
 * *submit → an administrator decides → something happens to a listing*, and
 * this table is those three: `add`, `claim`, `transfer`, `relinquish`,
 * `name_change`, `rebrand`, `relocation`. `kind` is what says which something.
 * Seven tables would be one state machine copied seven times, and an operator
 * visiting seven queues. The fourth row — reports — is `business_reports`,
 * because a report is made *about* a listing by somebody with no stake in it
 * and ends in a Trust & Safety case rather than in an edit.
 *
 * **`business_id` is null exactly on an `add`.** Enforced by a CHECK, because a
 * claim with no listing to claim is a row nothing can act on, and an `add`
 * carrying one is a claim that called itself something else. The column gains a
 * value on approval, which is what makes "which listing did this submission
 * create" answerable afterwards.
 *
 * **The verification token is hashed, never stored.** The same arrangement as
 * `user_tokens` and `event_participants.invite_token_hash`: a database dump
 * must not contain a working link, and the token exists only in the email it
 * was sent in.
 *
 * **`contact_email` is stored in the clear, and `submitted_by` is separate.**
 * The address is a *business* contact somebody typed into a listing form, not
 * an account identifier, so it is not a `PiiCipher` column — but it is personal
 * data belonging to whoever typed it, which is why `BusinessDataRightsContributor`
 * deletes these rows on erasure while leaving the listing.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  BusinessSubmissionKind,
  RebrandOutcome,
  SubmissionDecision,
  SubmissionStatus,
} from '@jeiger/contracts';

@Entity({ name: 'business_submissions' })
/** The §40 queue read: one kind, one status, oldest first. */
@Index('business_submissions_status_created_idx', ['status', 'kind', 'createdAt'])
/** "My submissions", and the erasure sweep. */
@Index('business_submissions_submitter_idx', ['submittedBy'])
/** "What is pending on this listing" — the claim and name-change checks. */
@Index('business_submissions_business_idx', ['businessId'])
export class BusinessSubmissionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  kind!: BusinessSubmissionKind;

  /** Null on an `add` until it is approved and creates one. */
  @Column({ name: 'business_id', type: 'uuid', nullable: true })
  businessId!: string | null;

  /** Null once the submitter's account is erased; the decision record survives. */
  @Column({ name: 'submitted_by', type: 'uuid', nullable: true })
  submittedBy!: string | null;

  @Column({ type: 'text', default: 'pending' })
  status!: SubmissionStatus;

  /** One of `BusinessSubmissionPayloadSchema`'s seven shapes, keyed by `kind`. */
  @Column({ name: 'payload_json', type: 'jsonb' })
  payload!: unknown;

  /** What the duplicate-detection engine found, if anything. */
  @Column({ name: 'duplicate_of_id', type: 'uuid', nullable: true })
  duplicateOfId!: string | null;

  @Column({ name: 'duplicate_score', type: 'double precision', nullable: true })
  duplicateScore!: number | null;

  /** §8's "new-listing vs existing" call on a rebrand or relocation. */
  @Column({ name: 'outcome', type: 'text', nullable: true })
  outcome!: RebrandOutcome | null;

  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'contact_email', type: 'text', nullable: true })
  contactEmail!: string | null;

  /** SHA-256 of the single-use link. Cleared the moment it is redeemed. */
  @Column({ name: 'verify_token_hash', type: 'text', nullable: true })
  verifyTokenHash!: string | null;

  @Column({ name: 'verify_expires_at', type: 'timestamptz', nullable: true })
  verifyExpiresAt!: Date | null;

  @Column({ name: 'email_verified_at', type: 'timestamptz', nullable: true })
  emailVerifiedAt!: Date | null;

  /**
   * An approval pressed before the contact address was proven (TASK-254). The
   * row stays `pending`; the moment the link is opened the held decision is
   * applied as `approval_held_by`, so neither side waits on the other.
   */
  @Column({ name: 'approval_held_at', type: 'timestamptz', nullable: true })
  approvalHeldAt!: Date | null;

  @Column({ name: 'approval_held_by', type: 'uuid', nullable: true })
  approvalHeldBy!: string | null;

  /** The administrator's `SubmissionDecision`, applied unchanged when the address is proven. */
  @Column({ name: 'approval_held_decision', type: 'jsonb', nullable: true })
  approvalHeldDecision!: SubmissionDecision | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
