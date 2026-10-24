/**
 * `GET /admin/product-comments/:commentId` — one product comment, for the
 * moderator deciding a Trust & Safety `comment` case (TASK-132c; PRD §12
 * q1235).
 *
 * A report on a product comment files a case naming `comment` and the id —
 * the type event comments use — and the case page drew exactly that, so a
 * moderator could neither read the words nor tell a product's comment from an
 * event's. This is the narrow read on the owner (`permission.case.read`, the
 * call case's posture, TASK-104c): the row as stored, never a list, so it
 * cannot become a way to browse people's comments.
 */

import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AdminProductCommentSchema, type AdminProductComment } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { ProductCommentParamDto } from './dto/product-comment.dto.js';
import { ProductCommentStore } from './product-comment.store.js';

@ApiTags('admin-product-comments')
@ApiBearerAuth()
@Controller({ path: 'admin/product-comments', version: '1' })
@AdminOnly()
export class AdminProductCommentsController {
  constructor(private readonly store: ProductCommentStore) {}

  @Get(':commentId')
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'One product comment, for a Trust & Safety `comment` case.',
    description:
      'The row as stored: its words while published, a tombstone after. A 404 means the id is ' +
      'not a product comment (an event comment, or one that no longer exists).',
  })
  @ApiOkResponse({ description: '`AdminProductComment`.' })
  @ApiNotFoundResponse({ description: 'Not a product comment.' })
  async get(@Param() params: ProductCommentParamDto): Promise<AdminProductComment> {
    const row = await this.store.findById(params.commentId);
    if (row === undefined) throw new NotFoundException('That is not a product comment.');
    return AdminProductCommentSchema.parse({
      id: row.id,
      productId: row.productId,
      parentId: row.parentId,
      authorId: row.authorId,
      byOwner: row.byOwner,
      body: row.body,
      status: row.status,
      removalReason: row.removalReason,
      likeCount: row.likeCount,
      replyCount: row.replyCount,
      editedAt: row.editedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    });
  }
}
