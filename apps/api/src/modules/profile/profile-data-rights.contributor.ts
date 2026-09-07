/**
 * What the `profile` module erases and exports for one person (`AUTH-6`).
 *
 * Two rows today — `AUTH-5`'s Date Mode toggle and when it last changed — and
 * a file whose whole point is that P18 will make it much longer without the
 * identity module's export builder changing at all.
 *
 * **The erasure is explicit even though `profiles` cascades.** The foreign key
 * is `ON DELETE CASCADE`, so deleting the `users` row would take this one with
 * it — but `ErasureService` deletes that row *last*, precisely so a failure
 * elsewhere leaves the account findable, and relying on a cascade that only
 * fires at the end would make this module's data the one thing that survives a
 * partial erasure. It also lets the receipt report a count.
 *
 * The registration is one call in `onModuleInit`, the same shape
 * `DatingModeHook` uses for the `can()` mode registry — and this class sits
 * beside it for that reason.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ProfileExportSectionSchema,
  type ProfileExportSection,
} from '@jeiger/contracts';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { Profile } from './entities/profile.entity.js';

@Injectable()
export class ProfileDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectRepository(Profile) private readonly profiles: Repository<Profile>,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'profile',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const result = await this.profiles.delete({ userId });
    return { removed: { profiles: result.affected ?? 0 } };
  }

  /** `null` for an account that never turned Date Mode on: there is no row. */
  private async exportFor(userId: string): Promise<ProfileExportSection> {
    const profile = await this.profiles.findOne({ where: { userId } });
    return ProfileExportSectionSchema.parse(
      profile === null
        ? null
        : {
            datingEnabled: profile.datingEnabled,
            datingChangedAt: profile.datingChangedAt?.toISOString() ?? null,
          },
    );
  }
}
