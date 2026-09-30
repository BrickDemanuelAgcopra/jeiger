/**
 * `modules/config` — central settings, the admin audit log, the RBAC engine and
 * the eligibility rules (`CFG-1`, `CFG-2`, `AUTH-7`).
 *
 * `@Global()` because `ConfigStore` is the only legal way to read a product
 * rule, and every module from P08 onward needs one. Making each of them import
 * this module would be twenty-seven identical import lines expressing nothing;
 * the store is infrastructure to them, like the `DataSource`.
 *
 * `AuditService` is exported for the same reason: every later admin mutation
 * has to write `admin_audit`, and a module that had to import this one to do so
 * would eventually skip it.
 *
 * `RbacService` joins them in P13. It is exported because three things outside
 * this folder need it and none of them should reach a table to get it: the
 * global `JwtAuthGuard`'s `IdentityService` builds `Principal.roles` from it,
 * `RolesGuard` asks it whether a permission is held, and P14's `can()` calls
 * `allows()` as PDD §6 step 5. What is *not* exported is any repository — a
 * module able to read `role_permissions` would eventually branch on a role name
 * inside itself, which is the same prohibition CLAUDE.md states for plan names.
 *
 * `EligibilityService` is deliberately **not** exported. Nothing asks it a
 * question directly: `EligibilityHook` registers it into
 * `GeoEligibilityRegistry` at boot, and P14's `can()` reaches it through that —
 * the same arrangement `DatingModeHook` has for step 3, and for the same reason.
 *
 * Note that this exports *services*, not repositories — the P08 flags module
 * reads config through `ConfigStore.get`, never through `config`'s tables
 * (CLAUDE.md, Backend).
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { EligibilityRegistriesModule } from '../entitlement/eligibility-registries.module.js';
import { AdminConfigController } from './admin-config.controller.js';
import { AdminAuditController } from './admin-audit.controller.js';
import { AuditService } from './audit.service.js';
import { ConfigStore } from './config-store.service.js';
import { IsConfigKeyConstraint, IsConfigScopeConstraint } from './dto/config.dto.js';
import { IntegrationRegistryModule } from './integrations/integration-registry.module.js';
import { AdminEligibilityController } from './eligibility/admin-eligibility.controller.js';
import { EligibilityHook } from './eligibility/eligibility.hook.js';
import { EligibilityService } from './eligibility/eligibility.service.js';
import { EligibilityRuleRow } from './eligibility/entities/eligibility-rule.entity.js';
import { AdminAudit } from './entities/admin-audit.entity.js';
import { ConfigSetting } from './entities/config-setting.entity.js';
import { AdminRolesController } from './rbac/admin-roles.controller.js';
import { MeRolesController } from './rbac/me-roles.controller.js';
import { IsRoleKeyConstraint } from './rbac/dto/rbac.dto.js';
import { Permission } from './rbac/entities/permission.entity.js';
import { RolePermission } from './rbac/entities/role-permission.entity.js';
import { Role } from './rbac/entities/role.entity.js';
import { UserRole } from './rbac/entities/user-role.entity.js';
import { RbacDataRightsContributor } from './rbac/rbac-data-rights.contributor.js';
import { RbacScopeParentRegistry } from './rbac/rbac-scope-parent.registry.js';
import { RbacService } from './rbac/rbac.service.js';
import { RolesGuard } from './rbac/roles.guard.js';
import { ConfigStagingSeedContributor } from './staging-seed.contributor.js';
import { RbacStagingSeedContributor } from './rbac/staging-seed.contributor.js';

@Global()
@Module({
  imports: [
    // Imported explicitly even though it is `@Global()`, because
    // `EligibilityHook` — a provider *of this module* — takes
    // `GeoEligibilityRegistry` from it. Relying on globality would make the
    // dependency a property of each composition root's import order rather than
    // of the module, and `notification-worker` (which loads `ConfigModule` for
    // `ConfigStore` and nothing else) would fail to start with a resolution
    // error naming a module it has no reason to know about.
    //
    // The *registries* rather than `EntitlementModule` since P14: that module
    // became `forRoot({ processors })`, and importing a dynamic module's bare
    // class provides nothing.
    EligibilityRegistriesModule,
    // P91c: the provider registry every composition root with `ConfigStore`
    // needs too (the email registry in `notification-worker`, AI in the
    // indexer). Global itself; imported here so no root can forget it.
    IntegrationRegistryModule,
    TypeOrmModule.forFeature([
      ConfigSetting,
      AdminAudit,
      Role,
      Permission,
      RolePermission,
      UserRole,
      EligibilityRuleRow,
    ]),
  ],
  controllers: [
    AdminConfigController,
    AdminRolesController,
    AdminEligibilityController,
    // P31: the two reads the admin console is gated on. `MeRolesController` is
    // the only route in this module that is not `@AdminOnly()` — it is about
    // the caller's own grants, which is how a console learns it may not render.
    MeRolesController,
    AdminAuditController,
  ],
  providers: [
    ConfigStore,
    AuditService,
    RbacService,
    // P100a · ADR-135: the subjects above a subject, which the group module
    // contributes (a network above its groups).
    RbacScopeParentRegistry,
    RolesGuard,
    RbacDataRightsContributor,
    EligibilityService,
    EligibilityHook,
    // Registered as providers so `class-validator`'s container can resolve them.
    IsConfigKeyConstraint,
    IsConfigScopeConstraint,
    IsRoleKeyConstraint,
    // The two `StagingSeedRegistry` contributors this module owns: the staging
    // config rows, and the role grants that bootstrap the first Super Admin
    // (P41 · TASK-041a).
    ConfigStagingSeedContributor,
    RbacStagingSeedContributor,
  ],
  exports: [ConfigStore, AuditService, RbacService, RbacScopeParentRegistry],
})
export class ConfigModule {}
