/**
 * `/admin/business-posts` — the review queue §25 gives the Super Admin
 * (P82 · `PAGE-1`; feature map §40 *Content ▸ Business Posts*).
 *
 * **The permission is the one the routes actually ask**, the P55 rule: a
 * business post is content, so it is `permission.content.moderate` — §38's
 * content moderator's job, and a permission that already exists.
 *
 * `/admin/sponsors` is the sibling queue and lives in `modules/group`, because
 * `sponsors` is that module's table and a controller here would have to inject
 * its service across the module boundary CLAUDE.md draws. Nest said so first,
 * refusing to resolve it.
 *
 * **Reads are non-mutating and writes are not**, which is the whole of how the
 * Read-only Auditor is stopped, and `admin-routes.e2e.test.ts` sweeps the
 * shipped router to prove it.
 *
 * **There is no business-facing report queue**, and that is deliberate: P50's
 * "second reader" pattern exists because an event comment is reported to Trust
 * & Safety *and* to the organizer. Here the author **is** the business, so a
 * queue on its own console would be handing the accused the complaints.
 * Reports go through `POST /reports`, the case is Trust & Safety's, and
 * `BusinessPageEnforcementListener` applies `remove_content`.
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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { BusinessPostService } from '../posts/business-post.service.js';
import { PostRemoveDto, PostReviewDto, PostReviewQueryDto } from './business-page.dto.js';
import { toOwnerPost, type OwnerPostView } from './business-page.views.js';

const DEFAULT_PAGE = { limit: 20, offset: 0 } as const;

@ApiTags('admin-business-posts')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/business-posts', version: '1' })
export class AdminBusinessPostsController {
  constructor(private readonly posts: BusinessPostService) {}

  @Get()
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'The review queue.',
    description:
      'Empty on a fresh platform: `business.post_review_mode` ships `auto`, so a submission is ' +
      'approved on arrival. One config write puts every post here instead (PRD §12 q547).',
  })
  @ApiOkResponse({ description: 'The posts awaiting a decision, oldest first.' })
  async queue(
    @Query() query: PostReviewQueryDto,
  ): Promise<{ items: OwnerPostView[]; total: number }> {
    const { items, total } = await this.posts.listForReview(query.reviewStatus ?? 'pending', {
      limit: query.limit ?? DEFAULT_PAGE.limit,
      offset: query.offset ?? DEFAULT_PAGE.offset,
    });
    return { items: items.map(toOwnerPost), total };
  }

  @Post(':postId/review')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Approve or reject a post.',
    description:
      'Approving a scheduled post whose instant has already passed publishes it on the next ' +
      'sweep — it stayed scheduled rather than failing silently when its moment arrived.',
  })
  @ApiOkResponse({ description: 'The post.' })
  async review(
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUser() principal: Principal,
    @Body() body: PostReviewDto,
  ): Promise<OwnerPostView> {
    return toOwnerPost(
      await this.posts.review(postId, body.decision, body.note ?? null, principal.id),
    );
  }

  @Post(':postId/remove')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Take a post down.',
    description:
      'The same tombstone the author’s own removal writes, carrying the moderator’s reason. ' +
      'A Trust & Safety case reaches the same method through `trust.action`.',
  })
  @ApiOkResponse({ description: 'The post.' })
  async remove(
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUser() principal: Principal,
    @Body() body: PostRemoveDto,
  ): Promise<OwnerPostView> {
    await this.posts.remove(postId, body.reason ?? null, principal.id);
    return toOwnerPost(await this.posts.require(postId));
  }
}
