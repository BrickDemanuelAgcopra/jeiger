/**
 * `business_ai_digests` — one business's generated text (P84b · `BIZ-6`,
 * `AI-1`; ADR-097).
 *
 * One row per listing or none, replaced whole by each rebuild and deleted when
 * the listing drops below `business.ai_digest_refresh.minReviews`. There is no
 * history: a superseded summary is not evidence of anything, unlike a ledger
 * row or a transition, and keeping one would mean deciding which of two
 * paragraphs a page renders.
 *
 * The provenance columns are here rather than in a log because the question
 * they answer is asked **of the row**: "which prompt wrote this, and how many
 * reviews had it seen?" — the first is what an operator needs when the copy
 * reads wrong, and the second is half of `businessDigestAction`.
 */

import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { BusinessHighlight, BusinessOffering } from '@jeiger/contracts';

@Entity({ name: 'business_ai_digests' })
export class BusinessDigestRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text', nullable: true })
  summary!: string | null;

  /** `BusinessHighlight[]`; each names the review it was taken from. */
  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  highlights!: BusinessHighlight[];

  /** `BusinessOffering[]`; each names one of this listing's own products. */
  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  offerings!: BusinessOffering[];

  @Column({ name: 'prompt_key', type: 'text' })
  promptKey!: string;

  @Column({ name: 'prompt_version', type: 'int' })
  promptVersion!: number;

  @Column({ type: 'text' })
  model!: string;

  /** How many reviews the listing had when this was written. */
  @Column({ name: 'source_review_count', type: 'int' })
  sourceReviewCount!: number;

  @Column({ name: 'generated_at', type: 'timestamptz' })
  generatedAt!: Date;
}
