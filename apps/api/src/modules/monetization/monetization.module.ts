/**
 * `modules/monetization` — the fee engine (PDD §4 `monetization`, §13; `MON-1`).
 *
 * **Opened by P26 with one slice: `fee_schedule` and `resolveFee`.** PDD §4
 * files five things under this module — "fee_schedule, ad auction, commissions,
 * partner programs, API metering, dynamic pricing" — and four of them are later
 * prompts (P79 the auction, P91 the metering, P92 the price book, P106 the
 * partner programs). The fee engine comes first because `MON-1` is P0 and
 * because every one of those four resolves a fee through it: a commission, a
 * CPC floor, an overage rate and a referral percentage are all `fee_schedule`
 * rows, which is the whole of feature map §39's closing rule.
 *
 * `@Global()`, and for the reason `TrustModule` is: **`FEE_ENGINE`**. Eight
 * later prompts charge somebody — gifts (P76), settlements and the RPS-loser
 * payment (P77), mobile billing (P78), ads (P79), tickets and dues (P86),
 * boosts (P87), the public API (P91), virtual goods (P102) — and not one of
 * them may read `fee_schedule`. The question is a port, so none of them has to
 * import this module to ask it.
 *
 * ## One export, and it is a port
 *
 * | Export | Asked by | Answers |
 * | --- | --- | --- |
 * | `FEE_ENGINE` | `commerce` (P26), then eight more | what does JEIGER charge on this amount, and which row said so |
 *
 * `FeeStore` is not exported, `FeeService` is not exported, and the entity is
 * not exported. A module that wants to *change* a fee does it through
 * `/admin/fee-schedule`, which is where the audit row is written.
 *
 * ## No `forRoot()` and no processors
 *
 * There is no background work here. A fee is resolved inside the request that
 * charges, and the reconciliation sweep that will read this table belongs to
 * `commerce` (which owns the ledger it reconciles against). A scheduler here
 * would be a thing that could fall behind, maintaining nothing.
 *
 * ## Why it is imported before `CommerceModule`
 *
 * `CommerceModule` injects `FEE_ENGINE`. Injection is not order-dependent for a
 * `@Global()` provider — `BusinessModule` has registered into `SearchModule`'s
 * registry the same way since P21 — so the ordering in the composition roots is
 * for a reader rather than for the container.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { FeeScheduleRowEntity } from './entities/fee-schedule.entity.js';
import { AdminFeesController } from './fees/admin-fees.controller.js';
import { FeeResolverService } from './fees/fee-resolver.service.js';
import { FEE_ENGINE } from './fees/fee.port.js';
import { FeeService } from './fees/fee.service.js';
import { FeeStore } from './fees/fee.store.js';
import { MonetizationStagingSeedContributor } from './staging-seed.contributor.js';
import { ClickOutService } from './click-outs/click-out.service.js';
import { ClickOutStore } from './click-outs/click-out.store.js';
import {
  AdminClickOutsController,
  ClickOutsController,
} from './click-outs/click-outs.controller.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([FeeScheduleRowEntity])],
  // TASK-339 · `MON-6`: tracked click-outs beside the fee schedule.
  controllers: [AdminFeesController, ClickOutsController, AdminClickOutsController],
  providers: [
    ClickOutStore,
    ClickOutService,
    FeeStore,
    FeeResolverService,
    FeeService,
    { provide: FEE_ENGINE, useExisting: FeeResolverService },
    // TASK-092d · staging `fee_schedule` fixtures (PRD §12 q789).
    MonetizationStagingSeedContributor,
  ],
  exports: [
    // The one seam, and nothing else. `FeeResolverService` itself is exported
    // alongside the token only because `AdminFeesController` — which lives in
    // this module — injects it directly for the preview route; nothing outside
    // resolves the class.
    FEE_ENGINE,
  ],
})
export class MonetizationModule {}
