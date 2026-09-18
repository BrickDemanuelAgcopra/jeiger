/**
 * Claims `MEDIA_OWNER_TYPES`' `verification` (P70 · `VER-1`).
 *
 * A selfie for photo verification is uploaded through the ordinary media
 * pipeline — magic bytes, EXIF stripped, re-encoded, private bucket (`MED-*`)
 * — with `ownerType: 'verification'` and the uploader's own account as
 * `ownerId`. Nobody else may attach one and nobody else may see one through
 * the gallery routes: a reviewer reaches it through `MEDIA_EVIDENCE`, behind
 * `permission.verification.read`, never through `isVisible`.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';

export const VERIFICATION_OWNER_TYPE: MediaOwnerType = 'verification';

@Injectable()
export class VerificationMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = VERIFICATION_OWNER_TYPE;

  constructor(private readonly registry: MediaOwnerRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    return ownerId === principal.id;
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    return principal !== null && principal.id === ownerId;
  }
}
