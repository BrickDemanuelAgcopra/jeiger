/**
 * `modules/config` — central settings and the admin audit log (`CFG-1`, `CFG-2`).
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
 * Note that this exports *services*, not repositories — the P08 flags module
 * reads config through `ConfigStore.get`, never through `config`'s tables
 * (CLAUDE.md, Backend).
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminConfigController } from './admin-config.controller.js';
import { AuditService } from './audit.service.js';
import { ConfigStore } from './config-store.service.js';
import { IsConfigKeyConstraint, IsConfigScopeConstraint } from './dto/config.dto.js';
import { AdminAudit } from './entities/admin-audit.entity.js';
import { ConfigSetting } from './entities/config-setting.entity.js';
import { AdminGuard } from './guards/admin.guard.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([ConfigSetting, AdminAudit])],
  controllers: [AdminConfigController],
  providers: [
    ConfigStore,
    AuditService,
    AdminGuard,
    // Registered as providers so `class-validator`'s container can resolve them
    // and so `AdminGuard.onModuleInit` runs — a guard attached only through
    // `@UseGuards` is instantiated by Nest but never registered as a provider,
    // and its lifecycle hooks would not fire.
    IsConfigKeyConstraint,
    IsConfigScopeConstraint,
  ],
  exports: [ConfigStore, AuditService],
})
export class ConfigModule {}
