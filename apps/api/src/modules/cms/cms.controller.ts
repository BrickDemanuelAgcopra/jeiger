/**
 * The CMS's public reads (P90 · `CMS-1`; feature map §35).
 *
 * Every route is `@Public()`: pages, legal documents, menus, announcements and
 * SEO are what a signed-out visitor reads first. The session, when there is
 * one, only changes which menu items and announcements a viewer sees — it is
 * read from `request.user` (never `@CurrentUser()`, which throws for a
 * visitor: P86c).
 *
 * **Who the viewer is comes from the server**: the session's user type and
 * roles, the entitlement matrix's plans, the edge's country header and the
 * flag evaluator. `platform` is the one thing a client states, as
 * `/flags/evaluate` lets it, because the server cannot know it and it grants
 * nothing — a rule naming a platform decides where an item is drawn.
 *
 * Nothing here mutates: the CMS's writes are the console's
 * (`AdminCmsController`) and an account's acceptances are its own
 * (`MeLegalController`).
 */

import { Controller, Get, Logger, Param, Query, Req } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  CmsAnnouncementList,
  CmsNavigationView,
  CmsPageList,
  CmsPageView,
  CmsSeoView,
  FlagPlatform,
  LegalDocumentView,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../entitlement/can/entitlement-resolver.service.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { FlagsService } from '../flags/flags.service.js';
import { buildRequestContext } from '../identity/request-context.js';
import type { Principal } from '../identity/identity.types.js';
import { translateCmsError } from './cms-errors.js';
import { CmsReadService, type CmsReadContext, type CmsViewerSource } from './cms-read.service.js';
import {
  CmsAnnouncementListResponse,
  CmsLocaleQueryDto,
  CmsMenuParamDto,
  CmsNavigationResponse,
  CmsPageListResponse,
  CmsPageResponse,
  CmsPagesQueryDto,
  CmsSeoQueryDto,
  CmsSeoResponse,
  CmsSlugParamDto,
  CmsViewerQueryDto,
  LegalDocumentResponse,
  LegalKindParamDto,
  LegalVersionParamDto,
} from './cms.dto.js';

export type CmsHttpRequest = EntitlementRequest &
  FlagRequestContext & {
    user?: Principal;
    geo?: { country?: string; city?: string };
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
  };

@ApiTags('cms')
@Controller({ path: 'cms', version: '1' })
export class CmsController {
  private readonly logger = new Logger(CmsController.name);

  constructor(
    private readonly read: CmsReadService,
    private readonly entitlements: EntitlementResolver,
    private readonly flags: FlagsService,
  ) {}

  @Get('pages')
  @Public()
  @ApiOperation({
    summary: 'The live pages, optionally of one kind — a blog index, the help centre.',
    description: 'Titles and summaries only, in the requested language or its fallback.',
  })
  @ApiOkResponse({ type: CmsPageListResponse })
  async pages(
    @Query() query: CmsPagesQueryDto,
    @Req() request: CmsHttpRequest,
  ): Promise<CmsPageList> {
    return this.read.pages(query.kind, contextOf(query, request));
  }

  @Get('pages/:slug')
  @Public()
  @ApiOperation({ summary: 'One live page: landing, FAQ, help, about, careers, blog or contact.' })
  @ApiOkResponse({ type: CmsPageResponse })
  @ApiNotFoundResponse({ description: 'No live page by that slug.' })
  async page(
    @Param() params: CmsSlugParamDto,
    @Query() query: CmsLocaleQueryDto,
    @Req() request: CmsHttpRequest,
  ): Promise<CmsPageView> {
    return translateCmsError(async () => this.read.page(params.slug, contextOf(query, request)));
  }

  @Get('legal/:kind')
  @Public()
  @ApiOperation({
    summary: 'The current version of a legal document.',
    description:
      '`version` is what `POST /me/legal/acceptances` must name; `requiresAcceptance` says ' +
      'whether this version is one every account is asked to accept.',
  })
  @ApiOkResponse({ type: LegalDocumentResponse })
  @ApiNotFoundResponse({ description: 'The document has not been published.' })
  async legal(
    @Param() params: LegalKindParamDto,
    @Query() query: CmsLocaleQueryDto,
    @Req() request: CmsHttpRequest,
  ): Promise<LegalDocumentView> {
    return translateCmsError(async () => this.read.legal(params.kind, contextOf(query, request)));
  }

  @Get('legal/:kind/versions/:version')
  @Public()
  @ApiOperation({
    summary: 'Any published version of a legal document — the text somebody accepted.',
    description: '`superseded` is true when a newer version exists.',
  })
  @ApiOkResponse({ type: LegalDocumentResponse })
  @ApiNotFoundResponse({ description: 'No such version.' })
  async legalVersion(
    @Param() params: LegalVersionParamDto,
    @Query() query: CmsLocaleQueryDto,
    @Req() request: CmsHttpRequest,
  ): Promise<LegalDocumentView> {
    return translateCmsError(async () =>
      this.read.legalVersion(params.kind, params.version, contextOf(query, request)),
    );
  }

  @Get('navigation/:menu')
  @Public()
  @ApiOperation({
    summary: 'A navigation menu as this viewer sees it.',
    description:
      'Each item’s visibility rule (audience, user type, role, plan, country, flag, platform) ' +
      'is decided here from what the server knows about the caller. A menu that was never ' +
      'published answers `version: null` and no items — a surface then draws its built-in one.',
  })
  @ApiOkResponse({ type: CmsNavigationResponse })
  async navigation(
    @Param() params: CmsMenuParamDto,
    @Query() query: CmsViewerQueryDto,
    @Req() request: CmsHttpRequest,
  ): Promise<CmsNavigationView> {
    return this.read.navigation(
      params.menu,
      this.viewerOf(request, query.platform),
      contextOf(query, request),
    );
  }

  @Get('announcements')
  @Public()
  @ApiOperation({
    summary: 'The announcements live now for this viewer.',
    description:
      'In-app announcements and seasonal campaigns whose window covers now and whose ' +
      'visibility rule matches the caller. A dismissal is the client’s to remember, keyed on ' +
      '`key` and `version` so an edited announcement shows again.',
  })
  @ApiOkResponse({ type: CmsAnnouncementListResponse })
  async announcements(
    @Query() query: CmsViewerQueryDto,
    @Req() request: CmsHttpRequest,
  ): Promise<CmsAnnouncementList> {
    return this.read.announcements(
      this.viewerOf(request, query.platform),
      contextOf(query, request),
    );
  }

  @Get('seo')
  @Public()
  @ApiOperation({ summary: 'The SEO metadata an editor wrote for one path.' })
  @ApiOkResponse({ type: CmsSeoResponse })
  @ApiNotFoundResponse({ description: 'Nothing is published for that path.' })
  async seo(@Query() query: CmsSeoQueryDto, @Req() request: CmsHttpRequest): Promise<CmsSeoView> {
    return translateCmsError(async () => this.read.seo(query.path, contextOf(query, request)));
  }

  /**
   * The viewer, lazily. Plans and flags are resolved only when a rule asks,
   * and a failure to resolve them **fails toward showing less**: an item gated
   * on a plan or a flag is hidden rather than shown to somebody who may not
   * hold it.
   */
  private viewerOf(request: CmsHttpRequest, stated?: FlagPlatform): CmsViewerSource {
    const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
    const platform = stated ?? client.platform;
    const user = request.user;
    return {
      base: {
        signedIn: user !== undefined,
        userType: user?.userType,
        roles: user?.roles ?? [],
        country: request.geo?.country,
        platform,
      },
      planIds: async () => {
        try {
          return await this.entitlements.planIdsOf(buildEntitlementContext(request));
        } catch (error) {
          this.logger.error(`plans unreadable; plan-gated items hidden: ${messageOf(error)}`);
          return [];
        }
      },
      flagsOn: async () => {
        try {
          const flags = await this.flags.evaluateAll(
            buildFlagContext(request, platform === undefined ? {} : { platform }),
          );
          return new Set(Object.keys(flags).filter((key) => flags[key] === true));
        } catch (error) {
          this.logger.error(`flags unreadable; flag-gated items hidden: ${messageOf(error)}`);
          return new Set<string>();
        }
      },
    };
  }
}

function contextOf(
  query: { locale?: string | undefined },
  request: CmsHttpRequest,
): CmsReadContext {
  return { locale: query.locale, country: request.geo?.country };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
