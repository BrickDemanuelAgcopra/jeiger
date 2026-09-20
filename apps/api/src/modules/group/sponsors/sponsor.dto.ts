/**
 * What a visitor sees of a sponsor (P82b · `PAGE-1`; feature map §25 row 5).
 *
 * A real `@ApiProperty` class rather than the plain interface the owner's view
 * is, because this one is on a `@Public()` route and therefore part of the
 * published API surface the contract test snapshots.
 *
 * **Neither `status` nor `decisionNote` is here**, and that is the whole
 * difference from `SponsorView`: the review state is a conversation between an
 * organizer and an administrator, and `updatedAt` would leak when a decision
 * was made. `PublicSponsorSchema` in `@jeiger/contracts` is the same omission,
 * expressed where the surfaces parse it.
 */

import { ApiProperty } from '@nestjs/swagger';
import type { SponsorScope } from '@jeiger/contracts';

import {
  toPublicSponsor,
  type PublicSponsorView,
} from '../../business/page/business-page.views.js';

export class PublicSponsorResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() scope!: SponsorScope;
  @ApiProperty({ format: 'uuid', nullable: true }) scopeId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ format: 'uuid' }) logoMediaId!: string;
  @ApiProperty({ nullable: true }) url!: string | null;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty() position!: number;
  @ApiProperty() createdAt!: string;
}

export function toPublicSponsorResponse(
  row: Parameters<typeof toPublicSponsor>[0],
): PublicSponsorResponse {
  const view: PublicSponsorView = toPublicSponsor(row);
  return { ...view, scopeId: view.scopeId };
}
