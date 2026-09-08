/**
 * `modules/business` — business listings, products and venues (PDD §4, `BIZ-*`).
 *
 * **Opened by P13 with one slice: the team (`CFG-2`, feature map §38).** P19 ·
 * TASK-019 owns this module and adds listings, the hours engine, add/claim,
 * verification and venue capability. Team management arrives first because it
 * is a *role* surface, not a business one: a team member is a `user_roles` row
 * at business scope, and everything it needs — the eight-rung ladder, the
 * scoped permission check, the audit — is P13's work. Waiting for P19 would
 * have meant shipping the RBAC engine with its business half untested.
 *
 * It holds no entity of its own yet, which is why there is no
 * `TypeOrmModule.forFeature` here: `businesses` is P19's table, and declaring
 * it now with no columns anybody reads is how a table acquires a meaning by
 * accident.
 *
 * Not `@Global()`. Nothing injects anything from this folder — the controller
 * reaches `RbacService` through the `@Global()` `ConfigModule`, which is the
 * dependency direction CLAUDE.md's module rule asks for.
 */

import { Module } from '@nestjs/common';

import { BusinessTeamController } from './business-team.controller.js';
import { IsTeamRoleKeyConstraint } from './dto/business-team.dto.js';

@Module({
  controllers: [BusinessTeamController],
  // Registered as a provider so `class-validator`'s container can resolve it,
  // as in `ConfigModule` and `FlagsModule`.
  providers: [IsTeamRoleKeyConstraint],
})
export class BusinessModule {}
