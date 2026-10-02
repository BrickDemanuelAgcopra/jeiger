/**
 * A campaign's creative variants, as the organization and a co-brand partner
 * see them (P101l · `ADS-3` over P101g; feature map §26 row 4 "co-branded,
 * dynamic content ads"; ADR-145 §3).
 *
 * Every move is the contracts' variant transition table, read for its actor:
 * the organization (`advertiser`) submits a draft — a co-branded one to its
 * partner, any other to review (`variantSubmitTarget`) — recalls one waiting
 * for its partner, edits a draft, rejected or declined one (back to draft) and
 * retires one; the **partner** approves or declines one waiting for it and
 * withdraws its consent from one in review or running. Submitting and editing
 * are `@Requires('enterprise.ads')` and ask `ads_creative_engine`; recalling,
 * retiring, declining and withdrawing are never gated, because stopping must
 * never depend on a plan.
 *
 * Pure and free of `server-only`.
 */

import {
  AD_CREATIVE_VARIANT_EDITABLE,
  AdCreativeVariantWriteSchema,
  canTransitionVariant,
  variantSubmitTarget,
  type AdCreativeVariantKind,
  type AdCreativeVariantStatus,
  type AdCreativeVariantWrite,
} from '@jeiger/contracts';
import type { z } from 'zod';

export const VARIANT_MOVES = ['submit', 'recall', 'retire'] as const;
export type VariantMove = (typeof VARIANT_MOVES)[number];

/** The organization's moves on a variant now, in display order. */
export function variantMovesFor(variant: {
  readonly kind: AdCreativeVariantKind;
  readonly status: AdCreativeVariantStatus;
}): VariantMove[] {
  return VARIANT_MOVES.filter((move) => {
    switch (move) {
      case 'submit':
        return (
          variant.status === 'draft' &&
          canTransitionVariant('draft', variantSubmitTarget(variant.kind), 'advertiser')
        );
      case 'recall':
        return (
          canTransitionVariant(variant.status, 'draft', 'advertiser') &&
          variant.status === 'awaiting_partner'
        );
      case 'retire':
        return canTransitionVariant(variant.status, 'retired', 'advertiser');
    }
  });
}

/** Whether the organization may change its words (it returns to draft). */
export function variantEditable(status: AdCreativeVariantStatus): boolean {
  return AD_CREATIVE_VARIANT_EDITABLE.includes(status);
}

export const PARTNER_DECISIONS = ['approve', 'decline', 'withdraw'] as const;
export type PartnerDecision = (typeof PARTNER_DECISIONS)[number];

const PARTNER_TARGET: Readonly<Record<PartnerDecision, AdCreativeVariantStatus>> = {
  approve: 'in_review',
  decline: 'declined',
  withdraw: 'retired',
};

/** What the co-brand partner may answer now, from the table for `partner`. */
export function partnerDecisionsFor(status: AdCreativeVariantStatus): PartnerDecision[] {
  return PARTNER_DECISIONS.filter((decision) =>
    canTransitionVariant(status, PARTNER_TARGET[decision], 'partner'),
  );
}

export const VARIANT_FIELDS = {
  variantId: 'variantId',
  kind: 'kind',
  headline: 'headline',
  body: 'body',
  cta: 'cta',
  /** The partner listing's address (its slug), resolved through the public read. */
  partner: 'partner',
  /** On an edit, the partner the variant already names — kept when the box is left empty. */
  currentPartner: 'currentPartnerId',
} as const;

const F = VARIANT_FIELDS;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The partner box as typed: a listing address like `/b/joes-bakery` or its bare slug. */
export function partnerSlugOf(value: string): string | null {
  const bare = value
    .trim()
    .replace(/^https?:\/\/[^/]+/u, '')
    .replace(/^\/+(?:b\/)?/u, '')
    .replace(/\/+$/u, '');
  return /^[a-z0-9][a-z0-9-]{0,99}$/u.test(bare) ? bare : null;
}

/**
 * `FormData` → the variant write, through the schema the API applies. The
 * partner is passed in already resolved (`null` for any other kind).
 */
export function parseVariantForm(
  form: FormData,
  partnerBusinessId: string | null,
):
  | { readonly ok: true; readonly data: AdCreativeVariantWrite }
  | { readonly ok: false; readonly error: z.ZodError } {
  const body = text(form, F.body);
  const parsed = AdCreativeVariantWriteSchema.safeParse({
    kind: text(form, F.kind),
    headline: text(form, F.headline),
    body: body.length === 0 ? null : body,
    cta: text(form, F.cta),
    partnerBusinessId,
  });
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: parsed.error };
}
