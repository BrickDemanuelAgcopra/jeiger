/**
 * `/api/v1/admin/badges` — the list side of feature map §40's **Users ▸
 * Elite/Recognitions** (`PROF-5`, `REV-3`; P85e · TASK-085e).
 *
 * ## Why this is a second controller rather than two more routes next door
 *
 * `AdminBadgesController` is `/admin/users/:userId/badges`: its subject is an
 * account, and every route there is "what does *this person* hold". Its header
 * has said since P18 that "there is no 'everyone who holds Elite' route here —
 * that is a list §40 files under Users, and P31 builds the console that needs
 * it." P31 could not build it, because nothing answered the query; the cohort
 * shipped as a sentence naming a future task instead. This is that query, and
 * its subject is a **badge**, so it is filed under one.
 *
 * ## It reads, and that is all
 *
 * Granting and revoking stay where they are, behind `permission.badge.manage`,
 * because §16 makes a recognition an *award* — a moderator who can remove a
 * photograph should not thereby be able to hand out Elite. These two are
 * `permission.user.read`, the key the §40 node already names and the one the
 * per-account read next door carries: a list of accounts is an account
 * question, and the derived **Read-only Auditor** holds it because neither
 * route mutates anything.
 *
 * ## The literal comes first
 *
 * `GET /admin/badges` is declared before `GET /admin/badges/:badgeKey/holders`
 * — Nest matches in declaration order and does not fall through (P54), and
 * `test/route-shadowing.e2e.test.ts` holds every method-and-pattern pair in the
 * shipped router to a reason. They cannot actually collide here, because the
 * parameterised one has a second segment; the order is the habit, not the fix.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { BadgeHolderPage, BadgeTally } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  BadgeHolderPageResponse,
  BadgeHoldersQueryDto,
  BadgeKeyParamDto,
  BadgeTallyResponse,
} from '../dto/badge.dto.js';
import { BadgeService } from './badge.service.js';

@ApiTags('admin/badges')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/badges', version: '1' })
export class AdminBadgeHoldersController {
  constructor(private readonly badges: BadgeService) {}

  @Get()
  @RequiresPermission('permission.user.read')
  @ApiOperation({
    summary: 'Every catalogued badge, with how many accounts hold it.',
    description:
      'Driven by the badge catalogue, not by the rows: a badge nobody holds is a zero rather than a ' +
      'missing line, so a recognition that has fallen out of use does not disappear from the console ' +
      'that manages it. `active` and `revoked` are counted separately, because a revocation keeps its row.',
  })
  @ApiOkResponse({ type: [BadgeTallyResponse] })
  async tally(): Promise<BadgeTally[]> {
    return this.badges.tally();
  }

  @Get(':badgeKey/holders')
  @RequiresPermission('permission.user.read')
  @ApiOperation({
    summary: 'The accounts holding one badge, newest grant first.',
    description:
      'An uncatalogued key is a 400 naming the parameter rather than an empty page, which would read ' +
      'as "nobody holds this". Each row carries the profile’s display name and never an address or a ' +
      'number — those are `identity`’s encrypted pair, searchable only through an exact-match blind index.',
  })
  @ApiOkResponse({ type: BadgeHolderPageResponse })
  async holders(
    @Param() params: BadgeKeyParamDto,
    @Query() query: BadgeHoldersQueryDto,
  ): Promise<BadgeHolderPage> {
    return this.badges.holders(params.badgeKey, query.status, {
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }
}
