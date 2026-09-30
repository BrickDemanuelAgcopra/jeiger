/**
 * `/api/v1/admin/ai/receptionist` — §40 AI ▸ Receptionist/Host (P99d ·
 * `AIP-1`, `AI-1`; feature map §23's Super Admin column).
 *
 * **One read, and it is the part a config row cannot say.** Every rule of the
 * receptionist is a `receptionist.*` config row, the `ai_receptionist` flag or
 * the `receptionist` plan cell, and the console reads and edits those through
 * `/admin/config`, `/admin/flags` and the entitlement matrix like any other.
 * What none of them answers is whether this deployment can actually take a
 * call: whether each listed provider is implemented by an adapter, whether its
 * credentials and **public webhook base** are deployed (environment values,
 * never rows), and which one a new number would be bought from. Plus two
 * counts — live numbers per provider (a number keeps answering through an
 * adapter an operator stopped listing) and businesses switched on.
 *
 * **Nothing about a business.** No id, no name, no call: an operator decides
 * the platform's rules, and a console that read a business's calls would be a
 * surveillance tool over its callers (PRD §12 q879's position; q904).
 *
 * `@AdminOnly()` + `permission.ai.manage`, the AI console's single grant (see
 * `AdminAiController`); no `@Requires()`, because an operator has no plan.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdminReceptionistStatus } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { ReceptionistStore } from './receptionist.store.js';
import { TelephonyRegistry } from './telephony/telephony.port.js';

@ApiTags('admin/ai')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ai/receptionist', version: '1' })
export class AdminReceptionistController {
  constructor(
    private readonly telephony: TelephonyRegistry,
    private readonly store: ReceptionistStore,
  ) {}

  @Get()
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Whether each telephony provider can take a call here, and two platform counts.',
    description:
      'Every rule is a `receptionist.*` config row; this answers what the rows cannot — whether ' +
      'an adapter implements each provider and whether its credentials and public webhook base ' +
      'are deployed. Names no business.',
  })
  @ApiOkResponse({
    description: 'Providers in `receptionist.telephony_providers` order, then unlisted adapters.',
  })
  async status(): Promise<AdminReceptionistStatus> {
    const [catalogue, available, counts] = await Promise.all([
      this.telephony.catalogue(),
      this.telephony.available(),
      this.store.platformCounts(),
    ]);

    const providers = catalogue.map(({ key, listed, adapter }) => {
      const readiness = adapter?.readiness() ?? { credentials: false, webhookBase: false };
      return {
        key,
        listed,
        implemented: adapter !== undefined,
        credentials: readiness.credentials,
        webhookBase: readiness.webhookBase,
        incomingUrl:
          adapter !== undefined && readiness.webhookBase ? adapter.webhookUrl('incoming') : null,
        liveNumbers: counts.liveNumbers.get(key) ?? 0,
      };
    });

    // The registry's own answer — what `number` would buy from — never a
    // restatement of its rule over the rows above.
    const preferred = available[0]?.name ?? null;

    return { providers, preferred, switchedOn: counts.switchedOn };
  }
}
