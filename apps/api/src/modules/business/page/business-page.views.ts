/**
 * Rows → the shapes the wire carries (P82 · `PAGE-1`).
 *
 * Its own file, the `services.views.ts` arrangement, because three controllers
 * and two consoles have to agree about what a post looks like and a projection
 * written inline in a controller is a projection the next controller copies.
 *
 * **Two views per row, and the difference is the point.** `toPublicPost` is
 * what a stranger reads: no review, no schedule, no reach. `toOwnerPost` is
 * what the dashboard reads, and it carries the moderator's note, the instants
 * and the promotion's count — facts about the business's own row that a
 * visitor has no business seeing.
 */

import {
  type BusinessPostKind,
  type BusinessPostReviewStatus,
  type BusinessPostStatus,
  type CustomCta,
  type PortfolioAlbumStatus,
  type PortfolioItemRole,
  type SponsorScope,
  type SponsorStatus,
} from '@jeiger/contracts';

import type { BusinessPostRow } from '../posts/business-post.entity.js';
import type { PortfolioAlbumRow, PortfolioItemRow } from '../portfolio/portfolio.entities.js';

/* ------------------------------------------------------------------ posts */

export interface PublicPostView {
  readonly id: string;
  readonly businessId: string;
  readonly kind: BusinessPostKind;
  readonly title: string;
  readonly body: string | null;
  readonly mediaIds: readonly string[];
  readonly cta: CustomCta | null;
  readonly productId: string | null;
  readonly publishedAt: string | null;
  readonly expiresAt: string | null;
}

export interface OwnerPostView extends PublicPostView {
  readonly status: BusinessPostStatus;
  readonly reviewStatus: BusinessPostReviewStatus;
  readonly reviewNote: string | null;
  readonly publishAt: string | null;
  readonly promoteFollowers: boolean;
  readonly promotedCount: number | null;
  readonly removalReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function toPublicPost(row: BusinessPostRow): PublicPostView {
  return {
    id: row.id,
    businessId: row.businessId,
    kind: row.kind,
    title: row.title,
    body: row.body,
    mediaIds: row.mediaIds,
    cta: row.cta,
    productId: row.productId,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

export function toOwnerPost(row: BusinessPostRow): OwnerPostView {
  return {
    ...toPublicPost(row),
    status: row.status,
    reviewStatus: row.reviewStatus,
    reviewNote: row.reviewNote,
    publishAt: row.publishAt?.toISOString() ?? null,
    promoteFollowers: row.promoteFollowers,
    promotedCount: row.promotedCount,
    removalReason: row.removalReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/* -------------------------------------------------------------- portfolio */

export interface PortfolioItemView {
  readonly id: string;
  readonly mediaId: string;
  readonly role: PortfolioItemRole;
  readonly caption: string | null;
  readonly position: number;
}

export interface PortfolioAlbumView {
  readonly id: string;
  readonly businessId: string;
  readonly status: PortfolioAlbumStatus;
  readonly title: string;
  readonly description: string | null;
  readonly costMinMinor: number | null;
  readonly costMaxMinor: number | null;
  readonly costCurrency: string | null;
  readonly timelineDays: number | null;
  readonly cta: CustomCta | null;
  readonly labels: readonly string[];
  readonly position: number;
  readonly items: readonly PortfolioItemView[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * `bigint` comes back from the driver as a string.
 *
 * Converted here rather than left as one, because the wire shape says
 * `costMinMinor: number | null` and a string would be a second money shape on
 * the same field. Safe: the column is bounded by the DTO's `MAX_MINOR`, well
 * inside `Number.MAX_SAFE_INTEGER`.
 */
function minorOf(value: string | null): number | null {
  return value === null ? null : Number(value);
}

export function toAlbum(
  album: PortfolioAlbumRow,
  items: readonly PortfolioItemRow[],
): PortfolioAlbumView {
  return {
    id: album.id,
    businessId: album.businessId,
    status: album.status,
    title: album.title,
    description: album.description,
    costMinMinor: minorOf(album.costMinMinor),
    costMaxMinor: minorOf(album.costMaxMinor),
    costCurrency: album.costCurrency,
    timelineDays: album.timelineDays,
    cta: album.cta,
    labels: album.labels,
    position: album.position,
    items: items.map((item) => ({
      id: item.id,
      mediaId: item.mediaId,
      role: item.role,
      caption: item.caption,
      position: item.position,
    })),
    createdAt: album.createdAt.toISOString(),
    updatedAt: album.updatedAt.toISOString(),
  };
}

/* --------------------------------------------------------------- sponsors */

export interface SponsorView {
  readonly id: string;
  readonly scope: SponsorScope;
  readonly scopeId: string | null;
  readonly name: string;
  readonly logoMediaId: string;
  readonly url: string | null;
  readonly description: string | null;
  readonly position: number;
  readonly status: SponsorStatus;
  readonly decisionNote: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The public view of a sponsor: a logo, a name and a link, and nothing about its review. */
export type PublicSponsorView = Omit<SponsorView, 'status' | 'decisionNote' | 'updatedAt'>;

export function toSponsor(row: {
  id: string;
  scope: SponsorScope;
  scopeId: string | null;
  name: string;
  logoMediaId: string;
  url: string | null;
  description: string | null;
  position: number;
  status: SponsorStatus;
  decisionNote: string | null;
  createdAt: Date;
  updatedAt: Date;
}): SponsorView {
  return {
    id: row.id,
    scope: row.scope,
    scopeId: row.scopeId,
    name: row.name,
    logoMediaId: row.logoMediaId,
    url: row.url,
    description: row.description,
    position: row.position,
    status: row.status,
    decisionNote: row.decisionNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPublicSponsor(row: Parameters<typeof toSponsor>[0]): PublicSponsorView {
  const { status, decisionNote, updatedAt, ...rest } = toSponsor(row);
  void status;
  void decisionNote;
  void updatedAt;
  return rest;
}
