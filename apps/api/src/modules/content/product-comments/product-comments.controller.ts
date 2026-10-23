/**
 * Product comments over HTTP (TASK-132 · `HOME-9`).
 *
 * | route | who |
 * |---|---|
 * | `GET /products/:productId/comments` | `@Public()`; the product's own visibility |
 * | `POST /products/:productId/comments` | a signed-in viewer (a reply names `parentId`) |
 * | `GET /product-comments/:commentId/replies` | `@Public()`; the product's own visibility |
 * | `PATCH`, `DELETE /product-comments/:commentId` | the author |
 * | `PUT`, `DELETE /product-comments/:commentId/like` | a signed-in viewer |
 * | `POST /product-comments/:commentId/report` | a signed-in viewer (filed with Trust & Safety) |
 * | `POST /product-comments/:commentId/remove` | whoever may act as the product's owner |
 *
 * A comment's own routes hang off `/product-comments` rather than
 * `/products/comments`, so no pattern here can be read as a product id — and
 * `/products/:productId/comments` is a shape no `modules/business` controller
 * registers (`route-shadowing.e2e.test.ts`).
 *
 * ## No `@Requires()`, deliberately
 *
 * Waived `universal` in `requires-sweep.e2e.test.ts`, the event comments'
 * reasoning: §29 sells no tier of commenting, liking or reporting, and taking a
 * comment down from your own product is the business running its own page. The
 * switch is the `product_comments` flag, asked in the service.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  ConflictException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { resolveTrustConfigContext, type TrustRequestContext } from '../../trust/trust-context.js';
import {
  ProductCommentLikeCountResponse,
  ProductCommentPageQueryDto,
  ProductCommentPageResponse,
  ProductCommentParamDto,
  ProductCommentProductParamDto,
  ProductCommentRepliesResponse,
  ProductCommentResponse,
  RemoveProductCommentDto,
  ReportProductCommentDto,
  UpdateProductCommentDto,
  WriteProductCommentDto,
} from './dto/product-comment.dto.js';
import { ProductCommentRefusedError, ProductComments } from './product-comments.service.js';

type Request = RequestWithPrincipal & TrustRequestContext;

@ApiTags('product-comments')
@Controller({ path: 'products/:productId/comments', version: '1' })
export class ProductCommentsController {
  constructor(private readonly comments: ProductComments) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'A product’s top-level comments, newest or oldest first.',
    description:
      'With the `product_comments` flag off: no items and `open: false`, so a page draws no section.',
  })
  @ApiOkResponse({ type: ProductCommentPageResponse })
  @ApiNotFoundResponse({ description: 'No such product, or not one this viewer may see.' })
  async list(
    @Req() request: Request,
    @Param() params: ProductCommentProductParamDto,
    @Query() query: ProductCommentPageQueryDto,
  ): Promise<ProductCommentPageResponse> {
    return translateProductCommentError(async () =>
      this.comments.list(
        request.user ?? null,
        params.productId,
        resolveTrustConfigContext(request),
        query,
      ),
    );
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Comment on a product, or reply to a comment on it.',
    description:
      'While the `product_comments` flag is on. A reply may nest at most ' +
      '`product.comment_thread_max_depth` deep; `product.comment_rate_per_hour` bounds how often.',
  })
  @ApiOkResponse({ type: ProductCommentResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: ProductCommentProductParamDto,
    @Body() body: WriteProductCommentDto,
  ): Promise<ProductCommentResponse> {
    return translateProductCommentError(async () =>
      this.comments.create(
        principal,
        params.productId,
        {
          body: body.body,
          ...(body.parentId === undefined ? {} : { parentId: body.parentId }),
        },
        resolveTrustConfigContext(request),
      ),
    );
  }
}

@ApiTags('product-comments')
@Controller({ path: 'product-comments/:commentId', version: '1' })
export class ProductCommentController {
  constructor(private readonly comments: ProductComments) {}

  @Get('replies')
  @Public()
  @ApiOperation({ summary: 'A comment’s direct replies, oldest first.' })
  @ApiOkResponse({ type: ProductCommentRepliesResponse })
  async replies(
    @Req() request: Request,
    @Param() params: ProductCommentParamDto,
    @Query() query: ProductCommentPageQueryDto,
  ): Promise<ProductCommentRepliesResponse> {
    return translateProductCommentError(async () =>
      this.comments.replies(
        request.user ?? null,
        params.commentId,
        resolveTrustConfigContext(request),
        query,
      ),
    );
  }

  @Patch()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Edit your own comment.' })
  @ApiOkResponse({ type: ProductCommentResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: ProductCommentParamDto,
    @Body() body: UpdateProductCommentDto,
  ): Promise<ProductCommentResponse> {
    return translateProductCommentError(async () =>
      this.comments.update(
        principal,
        params.commentId,
        body.body,
        resolveTrustConfigContext(request),
      ),
    );
  }

  @Delete()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete your own comment.',
    description: 'A comment with replies stays as a tombstone, so the thread keeps its shape.',
  })
  @ApiNoContentResponse()
  async delete(
    @CurrentUser() principal: Principal,
    @Param() params: ProductCommentParamDto,
  ): Promise<void> {
    await translateProductCommentError(async () =>
      this.comments.delete(principal, params.commentId),
    );
  }

  @Put('like')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Like a comment. Liking twice is one like.' })
  @ApiOkResponse({ type: ProductCommentLikeCountResponse })
  async like(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: ProductCommentParamDto,
  ): Promise<ProductCommentLikeCountResponse> {
    return translateProductCommentError(async () => ({
      likeCount: await this.comments.like(
        principal,
        params.commentId,
        resolveTrustConfigContext(request),
      ),
    }));
  }

  @Delete('like')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Take a like back.' })
  @ApiOkResponse({ type: ProductCommentLikeCountResponse })
  async unlike(
    @CurrentUser() principal: Principal,
    @Param() params: ProductCommentParamDto,
  ): Promise<ProductCommentLikeCountResponse> {
    return translateProductCommentError(async () => ({
      likeCount: await this.comments.unlike(principal, params.commentId),
    }));
  }

  @Post('report')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Report a comment to Trust & Safety.',
    description: 'The report reasons are `GET /report-reasons?entityType=comment`.',
  })
  @ApiNoContentResponse()
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: ProductCommentParamDto,
    @Body() body: ReportProductCommentDto,
  ): Promise<void> {
    await translateProductCommentError(async () =>
      this.comments.report(
        principal,
        params.commentId,
        { reason: body.reason, ...(body.note === undefined ? {} : { note: body.note }) },
        resolveTrustConfigContext(request),
      ),
    );
  }

  @Post('remove')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Take a comment down from your own product, as its business.',
    description: 'Leaves a tombstone with the reason.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: ProductCommentParamDto,
    @Body() body: RemoveProductCommentDto,
  ): Promise<void> {
    await translateProductCommentError(async () =>
      this.comments.remove(principal, params.commentId, body.reason),
    );
  }
}

/** Run a service call and turn its refusal into one status per reason. */
export async function translateProductCommentError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ProductCommentRefusedError)) throw error;
    const body = { message: error.message, ...error.details, reason: error.reason };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'flag':
      case 'not_permitted': {
        throw new ForbiddenException(body);
      }
      case 'gone': {
        throw new ConflictException(body);
      }
      case 'throttled': {
        throw new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
      }
      case 'invalid': {
        throw new BadRequestException(body);
      }
    }
  }
}
