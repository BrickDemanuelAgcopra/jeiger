/**
 * The one table this module owns, made available to both of its halves.
 *
 * `DatingModule` (api-core, api-worker) writes it and pages candidates;
 * `DatingIndexModule` (the indexer) reads it into the candidate document. The
 * indexer has no `SocialModule`, so the engine cannot live there, and the
 * engine's process has no reason to build documents — the split
 * `EventJobsModule` and `GameJobsModule` already take.
 */

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { DatingPreferencesRow } from './preferences/dating-preferences.entity.js';
import { DatingPreferencesStore } from './preferences/dating-preferences.store.js';

@Module({
  imports: [TypeOrmModule.forFeature([DatingPreferencesRow])],
  providers: [DatingPreferencesStore],
  exports: [DatingPreferencesStore],
})
export class DatingPreferencesModule {}
