/**
 * A restaurant's menus from its dashboard — the menu manager and Menu Vision
 * (P98a · `RST-3`; feature map §22 row 5 "Configure/integrate"; ADR-132).
 *
 * Every route asks **`permission.menu.manage` at the business**: the key the
 * Owner, Manager and Restaurant Host roles hold, and whose `gates` carry
 * `menu_vision`.
 *
 * **`@Requires('menu_vision')`** is on the one route that uses the capability
 * §29 sells — reading a photograph into a draft — and the service asks the
 * same key of the **owner's** plan (q868). Writing a menu by hand is sold by no
 * tier, so it carries no feature key and the service asks the `restaurant`
 * switch (q886); applying or discarding a draft already read, and archiving,
 * carry nothing more — finishing work is never gated (ADR-089 §2).
 *
 * Paths: `menus/:menuId`, `menu-sections/:sectionId`, `menu-items/:itemId` and
 * `menu-imports/:importId` are four prefixes rather than one nested tree, so no
 * literal and parameter ever share a depth (P54).
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  Menu,
  MenuImport,
  MenuImportList,
  MenuItem,
  MenuList,
  MenuSection,
} from '@jeiger/contracts';

import { AiThrottle } from '../../../security/throttle-buckets.js';
import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../restaurant.errors.js';
import type { RestaurantHttpRequest } from '../restaurants.controller.js';
import {
  MenuCreateDto,
  MenuDraftDto,
  MenuImportCreateDto,
  MenuItemWriteDto,
  MenuSectionWriteDto,
  MenuUpdateDto,
  plain,
} from './menu.dto.js';
import type { MenuActor } from './menu.service.js';
import { MenuService } from './menu.service.js';
import { MenuVisionService } from './menu-vision.service.js';

/** The key every menu route asks at the business. */
export const MENU_PERMISSION = 'permission.menu.manage';

const SCOPE = { scopeParam: 'businessId' } as const;

const actorOf = (principal: Principal, request: RestaurantHttpRequest): MenuActor => ({
  userId: principal.id,
  flags: buildFlagContext(request),
});

@ApiTags('business-menus')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class MenusController {
  constructor(
    private readonly menus: MenuService,
    private readonly vision: MenuVisionService,
  ) {}

  @Get('menus')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Every active menu, section and dish, as the manager edits them.' })
  @ApiOkResponse({ description: '`{ menus }`.' })
  async list(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<MenuList> {
    return answer(() => this.menus.list(businessId));
  }

  @Post('menus')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Create a menu; its currency is fixed from now on.' })
  @ApiCreatedResponse({ description: 'The menu, with no sections.' })
  async createMenu(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuCreateDto,
  ): Promise<Menu> {
    return answer(() =>
      this.menus.createMenu(actorOf(principal, request), businessId, plain(body)),
    );
  }

  @Put('menus/:menuId')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Rename, describe or reorder a menu.' })
  @ApiOkResponse({ description: 'The menu.' })
  async updateMenu(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuUpdateDto,
  ): Promise<Menu> {
    return answer(() =>
      this.menus.updateMenu(actorOf(principal, request), businessId, menuId, plain(body)),
    );
  }

  @Post('menus/:menuId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Archive a menu with its sections and dishes. Never gated.' })
  @ApiNoContentResponse({ description: 'Archived.' })
  async archiveMenu(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
  ): Promise<void> {
    await answer(() => this.menus.archiveMenu(actorOf(principal, request), businessId, menuId));
  }

  @Post('menus/:menuId/sections')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Add a section ("category") to a menu.' })
  @ApiCreatedResponse({ description: 'The section, with no dishes.' })
  async createSection(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuSectionWriteDto,
  ): Promise<MenuSection> {
    return answer(() =>
      this.menus.createSection(actorOf(principal, request), businessId, menuId, plain(body)),
    );
  }

  @Put('menu-sections/:sectionId')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Rename, describe or reorder a section.' })
  @ApiOkResponse({ description: 'The section with its dishes.' })
  async updateSection(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuSectionWriteDto,
  ): Promise<MenuSection> {
    return answer(() =>
      this.menus.updateSection(actorOf(principal, request), businessId, sectionId, plain(body)),
    );
  }

  @Post('menu-sections/:sectionId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Archive a section with its dishes. Never gated.' })
  @ApiNoContentResponse({ description: 'Archived.' })
  async archiveSection(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
  ): Promise<void> {
    await answer(() => this.menus.archiveSection(businessId, sectionId));
  }

  @Post('menu-sections/:sectionId/items')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Add a dish: price, dietary marks, popular, photos from the gallery.',
  })
  @ApiCreatedResponse({ description: 'The dish.' })
  async createItem(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuItemWriteDto,
  ): Promise<MenuItem> {
    return answer(() =>
      this.menus.createItem(actorOf(principal, request), businessId, sectionId, plain(body)),
    );
  }

  @Put('menu-items/:itemId')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Replace a dish.' })
  @ApiOkResponse({ description: 'The dish.' })
  async updateItem(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuItemWriteDto,
  ): Promise<MenuItem> {
    return answer(() =>
      this.menus.updateItem(actorOf(principal, request), businessId, itemId, plain(body)),
    );
  }

  @Post('menu-items/:itemId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Take a dish off the menu. Never gated.' })
  @ApiNoContentResponse({ description: 'Archived.' })
  async archiveItem(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ): Promise<void> {
    await answer(() => this.menus.archiveItem(businessId, itemId));
  }

  @Post('menu-imports')
  @AiThrottle()
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @Requires('menu_vision')
  @ApiOperation({
    summary: 'Menu Vision: read a gallery photograph of a menu into a draft for review.',
    description:
      'Runs the `menu.vision_prompt_key` vision prompt through `AI_ENGINE`. Refused ' +
      '`vision_unavailable` (503, with `cause`) when it cannot run here and `vision_unreadable` ' +
      '(422) when no menu could be read. Publishes nothing.',
  })
  @ApiCreatedResponse({ description: 'The import, `draft`.' })
  async importMenu(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuImportCreateDto,
  ): Promise<MenuImport> {
    return answer(() => this.vision.import(actorOf(principal, request), businessId, plain(body)));
  }

  @Get('menu-imports')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The Menu Vision drafts still waiting for review, newest first.',
    description: 'At most `MENU_OPEN_DRAFTS_MAX`; an applied or discarded import is not listed.',
  })
  @ApiOkResponse({ description: '`{ imports }`.' })
  async openImports(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<MenuImportList> {
    return answer(() => this.vision.openDrafts(businessId));
  }

  @Get('menu-imports/:importId')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One Menu Vision import and its draft.' })
  @ApiOkResponse({ description: 'The import.' })
  async getImport(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ): Promise<MenuImport> {
    return answer(() => this.vision.get(businessId, importId));
  }

  @Post('menu-imports/:importId/apply')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Publish the reviewed draft as a new menu. Not gated by the plan.',
  })
  @ApiOkResponse({ description: 'The import, `applied`, naming its menu.' })
  async applyImport(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: MenuDraftDto,
  ): Promise<MenuImport> {
    return answer(() =>
      this.vision.apply(actorOf(principal, request), businessId, importId, plain(body)),
    );
  }

  @Post('menu-imports/:importId/discard')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Close a draft without publishing it.' })
  @ApiOkResponse({ description: 'The import, `discarded`.' })
  async discardImport(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ): Promise<MenuImport> {
    return answer(() => this.vision.discard(businessId, importId));
  }
}
