/**
 * `modules/profile` — the unified profile (PDD §4, `PROF-*`).
 *
 * **Opened by P11 with one slice: Date Mode (`AUTH-5`).** P18 · TASK-018 owns
 * this module and adds display name, bio, the field catalogue, media, privacy
 * and completion %. The toggle lives here rather than in `identity` for one
 * reason: PDD §5.2 puts `dating_enabled` on `profiles`, and a table two modules
 * write is exactly what CLAUDE.md's module rule forbids. Putting it in identity
 * would have made `profiles` that table the moment P18 arrived.
 *
 * Not `@Global()`. Nothing injects anything from this folder: the `can()`
 * pipeline reaches Date Mode through `ModeEligibilityRegistry`, which
 * `DatingModeHook` registers into at boot, and the toggle's only other consumer
 * is its own controller. When P65 needs "is Date Mode on", it will get it from
 * `user.mode_changed` on the bus — it is already published — rather than by
 * importing this module.
 *
 * It reads `Principal.phoneVerified` off `request.user` and reads `users` never.
 *
 * P12 adds one more registration of the same shape: `ProfileDataRightsContributor`
 * is how `profiles` is erased and exported without `modules/identity` — which
 * runs both jobs — ever naming this table.
 *
 * **P16 adds the `PROF-3` field catalogue**, `profile_fields`, and it is here
 * rather than in `modules/taxonomy` because PDD §4 gives the `profile` row
 * "field catalog" in words — and because P18's `profile_field_values` validates
 * against it, which would otherwise be a table two modules read. It is the
 * first thing this module exports: `ProfileFieldService` is what P18 and P65
 * ask "what fields are there, and which are filterable here".
 */

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { DatingModeService } from './dating-mode.service.js';
import { Profile } from './entities/profile.entity.js';
import { ProfileFieldRow } from './entities/profile-field.entity.js';
import { AdminProfileFieldsController } from './fields/admin-profile-fields.controller.js';
import { ProfileFieldsController } from './fields/profile-fields.controller.js';
import { ProfileFieldService } from './fields/profile-field.service.js';
import { MeDatingModeController } from './me-dating-mode.controller.js';
import { DatingModeHook } from './mode/dating-mode.hook.js';
import { ProfileDataRightsContributor } from './profile-data-rights.contributor.js';

@Module({
  imports: [TypeOrmModule.forFeature([Profile, ProfileFieldRow])],
  controllers: [MeDatingModeController, ProfileFieldsController, AdminProfileFieldsController],
  providers: [DatingModeService, DatingModeHook, ProfileDataRightsContributor, ProfileFieldService],
  exports: [ProfileFieldService],
})
export class ProfileModule {}
