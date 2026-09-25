/**
 * An account's own standing on the legal documents (P90 · `CMS-1`) — the
 * "legal acceptance recorded" half of P90's acceptance.
 *
 * No `@Requires()`: **self-service** in `requires-sweep`'s vocabulary. An
 * account agreeing to the platform's terms is not a capability any plan could
 * withhold — a plan that could would be selling the right to agree.
 * Authenticated (the global guard), and gated by nothing else.
 *
 * `POST …/acceptances` is idempotent by construction — the same account,
 * kind and version is one row — so it takes no `Idempotency-Key`.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { LegalAcceptance, MyLegalStatus } from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { translateCmsError } from './cms-errors.js';
import { CmsReadService } from './cms-read.service.js';
import {
  AcceptLegalDocumentDto,
  LegalAcceptanceResponse,
  MyLegalStatusResponse,
} from './cms.dto.js';
import { LegalAcceptanceService } from './legal-acceptance.service.js';

@ApiTags('cms')
@ApiBearerAuth()
@Controller({ path: 'me/legal', version: '1' })
export class MeLegalController {
  constructor(
    private readonly read: CmsReadService,
    private readonly acceptances: LegalAcceptanceService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Where this account stands on each legal document.',
    description:
      '`needsAcceptance` is true when a version marked `requiresAcceptance` has been published ' +
      'since the account last accepted — the prompt a surface shows.',
  })
  @ApiOkResponse({ type: MyLegalStatusResponse })
  async status(@CurrentUser() principal: Principal): Promise<MyLegalStatus> {
    return this.read.myLegal(principal.id);
  }

  @Post('acceptances')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept the current version of a legal document.',
    description:
      'Records the account, the kind, the version, the language and the platform — never an ' +
      'address or a device. Accepting the same version again returns the first acceptance.',
  })
  @ApiOkResponse({ type: LegalAcceptanceResponse })
  @ApiConflictResponse({
    description:
      '`version_not_current`: that version is not the live one (`details.currentVersion` is).',
  })
  async accept(
    @CurrentUser() principal: Principal,
    @Body() body: AcceptLegalDocumentDto,
  ): Promise<LegalAcceptance> {
    return translateCmsError(async () =>
      this.acceptances.accept({
        userId: principal.id,
        kind: body.kind,
        version: body.version,
        locale: body.locale ?? null,
        platform: body.platform ?? null,
      }),
    );
  }
}
