/**
 * The `venue_payment` media owner — TASK-282 (`EVT-26`, `BIZ-11`).
 *
 * An owner id is one of two things, told apart by looking for a payment first:
 *
 * - **A venue booking payment** — the organizer's receipt. Only its payer may
 *   attach, only while it is a due manual payment with no proof yet. The payer
 *   and the venue's team (`permission.reservation.manage`) may look.
 * - **A business** — its QR Ph code. Its editors (`permission.business.edit`)
 *   attach; any signed-in person may look, because an organizer who owes the
 *   venue must scan it.
 *
 * Never public (`media.public_owner_types` does not list the type): every read
 * is a short-lived signed URL. A contributor that cannot answer throws, and
 * `MediaOwnerRegistry` turns that into a denial.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { MediaOwnerType } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { RbacService } from '../config/rbac/rbac.service.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../content/media/owners/media-owner.registry.js';
import type { Principal } from '../identity/identity.types.js';
import { VenueBookingPaymentRow } from './entities/venue-booking-payment.entity.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

@Injectable()
export class VenuePaymentMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType: MediaOwnerType = 'venue_payment';

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: MediaOwnerRegistry,
    private readonly rbac: RbacService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    if (!UUID.test(ownerId)) return false;
    const payment = await this.payment(ownerId);
    if (payment !== null) {
      return (
        payment.payerUserId === principal.id &&
        payment.rail === 'manual_qr' &&
        payment.status === 'due' &&
        payment.proofSubmittedAt === null
      );
    }
    return this.rbac.can(principal.id, 'permission.business.edit', ownerId);
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    if (principal === null || !UUID.test(ownerId)) return false;
    const payment = await this.payment(ownerId);
    if (payment === null) return true;
    if (payment.payerUserId === principal.id) return true;
    return this.rbac.can(principal.id, 'permission.reservation.manage', payment.businessId);
  }

  private payment(id: string): Promise<VenueBookingPaymentRow | null> {
    return this.dataSource.getRepository(VenueBookingPaymentRow).findOne({ where: { id } });
  }
}
