/**
 * The affiliate program's background work, for `api-worker` alone
 * (TASK-106c): the `gift.updated` listener that attributes and reverses
 * conversions. It imports `AffiliatesModule` — static, so the instance is the
 * one the root already built — which also brings the data-rights contributor
 * into the process erasure runs in.
 */

import { Module } from '@nestjs/common';

import { AffiliateGiftsListener } from './affiliate-gifts.listener.js';
import { AffiliatesModule } from './affiliates.module.js';

@Module({
  imports: [AffiliatesModule],
  providers: [AffiliateGiftsListener],
})
export class AffiliatesJobsModule {}
