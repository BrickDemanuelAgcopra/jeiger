/**
 * §40's CMS console over `/admin/cms` (P90 · `CMS-1`; feature map §35's
 * Super Admin column: Editorial CMS, Page CMS, Legal/SEO CMS, Navigation
 * manager, Campaign manager's in-app half).
 *
 * Every route carries `@AdminOnly()` **and** names its permission —
 * `permission.cms.read` for the reads (so the Read-only Auditor sees the
 * console) and `permission.cms.manage` for every write. Each write records its
 * `admin_audit` row inside its own transaction (`CmsDocumentService`), and a
 * publish or unpublish announces and revalidates only after it commits.
 *
 * `/admin/feed/rules` stays the masonry's editor (HOME-7), and the content
 * catalogues stay `/admin/catalogs` (localised per row since P18) — §35 names
 * both, and neither is rebuilt here.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type {
  CmsDocumentDetail,
  CmsDocumentList,
  CmsRevisionDetail,
  LegalAcceptanceCounts,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { CMS_DEFAULT_PAGE_SIZE } from './cms.constants.js';
import { translateCmsError } from './cms-errors.js';
import { CmsDocumentService } from './cms-document.service.js';
import {
  AdminCmsDocumentsQueryDto,
  CmsDocumentDetailResponse,
  CmsDocumentIdParamDto,
  CmsDocumentListResponse,
  CmsRevisionDetailResponse,
  CmsRevisionParamDto,
  CreateCmsDocumentDto,
  LegalAcceptanceCountsResponse,
  LegalKindParamDto,
  SaveCmsDraftDto,
} from './cms.dto.js';

const INVALID = {
  description:
    '`invalid`: the body does not fit its type. `details.fieldErrors` lists each field ' +
    '(`draft.locales`, `draft.items.2.labels`) with a code and a message.',
};

@ApiTags('admin-cms')
@ApiBearerAuth()
@Controller({ path: 'admin/cms', version: '1' })
@AdminOnly()
export class AdminCmsController {
  constructor(private readonly documents: CmsDocumentService) {}

  /* ------------------------------------------------------------------ reads */

  @Get('documents')
  @RequiresPermission('permission.cms.read')
  @ApiOperation({
    summary: 'Every CMS document, newest edit first, optionally one type or status.',
  })
  @ApiOkResponse({ type: CmsDocumentListResponse })
  async list(@Query() query: AdminCmsDocumentsQueryDto): Promise<CmsDocumentList> {
    return this.documents.list({
      type: query.type,
      status: query.status,
      kinds: query.kind,
      limit: query.limit ?? CMS_DEFAULT_PAGE_SIZE,
      offset: query.offset ?? 0,
    });
  }

  @Get('documents/:id')
  @RequiresPermission('permission.cms.read')
  @ApiOperation({ summary: 'One document: its draft, what is live, and every revision.' })
  @ApiOkResponse({ type: CmsDocumentDetailResponse })
  async detail(@Param() params: CmsDocumentIdParamDto): Promise<CmsDocumentDetail> {
    return translateCmsError(async () => this.documents.detail(params.id));
  }

  @Get('documents/:id/revisions/:version')
  @RequiresPermission('permission.cms.read')
  @ApiOperation({ summary: 'One published revision, exactly as it went live.' })
  @ApiOkResponse({ type: CmsRevisionDetailResponse })
  async revision(@Param() params: CmsRevisionParamDto): Promise<CmsRevisionDetail> {
    return translateCmsError(async () => this.documents.revision(params.id, params.version));
  }

  @Get('legal/:kind/acceptances')
  @RequiresPermission('permission.cms.read')
  @ApiOperation({
    summary: 'How many accounts accepted each version of a legal document.',
    description: 'Counts only. No account is named here or anywhere else in the console.',
  })
  @ApiOkResponse({ type: LegalAcceptanceCountsResponse })
  async acceptances(@Param() params: LegalKindParamDto): Promise<LegalAcceptanceCounts> {
    return this.documents.acceptanceCounts(params.kind);
  }

  /* ----------------------------------------------------------------- writes */

  @Post('documents')
  @RequiresPermission('permission.cms.manage')
  @ApiOperation({ summary: 'Start a document as a draft. Nothing is live until it is published.' })
  @ApiCreatedResponse({ type: CmsDocumentDetailResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  @ApiConflictResponse({ description: '`document_exists`: that type already has that key.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateCmsDocumentDto,
  ): Promise<CmsDocumentDetail> {
    return translateCmsError(async () =>
      this.documents.create(body.type, body.key, body.draft, principal.id),
    );
  }

  @Put('documents/:id/draft')
  @RequiresPermission('permission.cms.manage')
  @ApiOperation({ summary: 'Replace the draft. What is live does not change.' })
  @ApiOkResponse({ type: CmsDocumentDetailResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  async saveDraft(
    @CurrentUser() principal: Principal,
    @Param() params: CmsDocumentIdParamDto,
    @Body() body: SaveCmsDraftDto,
  ): Promise<CmsDocumentDetail> {
    return translateCmsError(async () =>
      this.documents.saveDraft(params.id, body.draft, principal.id),
    );
  }

  @Post('documents/:id/publish')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.cms.manage')
  @ApiOperation({
    summary: 'Publish the draft as the next revision.',
    description:
      'Refused when the draft lacks the platform’s default language anywhere, or is what is ' +
      'already live. After it commits, every consumer-web pod is told which cache tags to drop.',
  })
  @ApiOkResponse({ type: CmsDocumentDetailResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  @ApiConflictResponse({ description: '`nothing_to_publish`: the draft is what is live.' })
  async publish(
    @CurrentUser() principal: Principal,
    @Param() params: CmsDocumentIdParamDto,
  ): Promise<CmsDocumentDetail> {
    return translateCmsError(async () => this.documents.publish(params.id, principal.id));
  }

  @Post('documents/:id/unpublish')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.cms.manage')
  @ApiOperation({ summary: 'Take a document down. Its revisions stay.' })
  @ApiOkResponse({ type: CmsDocumentDetailResponse })
  @ApiConflictResponse({ description: '`not_published`: it is not live.' })
  async unpublish(
    @CurrentUser() principal: Principal,
    @Param() params: CmsDocumentIdParamDto,
  ): Promise<CmsDocumentDetail> {
    return translateCmsError(async () => this.documents.unpublish(params.id, principal.id));
  }

  @Post('documents/:id/revisions/:version/restore')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.cms.manage')
  @ApiOperation({ summary: 'Copy a revision back into the draft. Nothing live changes.' })
  @ApiOkResponse({ type: CmsDocumentDetailResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  async restore(
    @CurrentUser() principal: Principal,
    @Param() params: CmsRevisionParamDto,
  ): Promise<CmsDocumentDetail> {
    return translateCmsError(async () =>
      this.documents.restore(params.id, params.version, principal.id),
    );
  }

  @Delete('documents/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission('permission.cms.manage')
  @ApiOperation({ summary: 'Delete a document that was never published.' })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiConflictResponse({
    description: '`published_document`: it has history; unpublish it instead.',
  })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: CmsDocumentIdParamDto,
  ): Promise<void> {
    await translateCmsError(async () => this.documents.delete(params.id, principal.id));
  }
}
