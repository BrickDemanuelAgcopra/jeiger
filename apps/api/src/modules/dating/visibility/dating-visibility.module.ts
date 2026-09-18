/**
 * The one table Snooze and Incognito share between the dating module's two
 * halves (P71 · `DATE-7`) — the `DatingPreferencesModule` arrangement:
 * `DatingModule` (routes, the engine's read-time filter, the timers) and
 * `DatingIndexModule` (the indexer's `snooze` contributor) both import it.
 */

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { DatingVisibilityRow } from './dating-visibility.entity.js';
import { DatingVisibilityStore } from './dating-visibility.store.js';

@Module({
  imports: [TypeOrmModule.forFeature([DatingVisibilityRow])],
  providers: [DatingVisibilityStore],
  exports: [DatingVisibilityStore],
})
export class DatingVisibilityModule {}
