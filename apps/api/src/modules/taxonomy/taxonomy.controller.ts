/**
 * `/api/v1/taxonomy` — the consumer half of the vocabulary.
 *
 * Four reads and no writes, which is why nothing here carries `@Requires()`:
 * CLAUDE.md asks for it on every *mutating* endpoint, and a category list is
 * not one. Every route is `@Public()` for the same reason feature map §3 puts
 * "Browse" in the Consumer column — a logged-out visitor filtering a search
 * needs the filter names, and gating them would make the sign-up page the first
 * thing anybody sees.
 *
 * **Disabled rows are never served here.** The console sees them so an
 * administrator can re-enable one; a client that received them would have to be
 * trusted to filter, and "hidden from every consumer surface" is what
 * `disabled` means.
 */

import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import type {
  VenueTypeList,
  AttributeGroupWithAttributes,
  CatalogItem,
  Category,
  CategoryNode,
  Topic,
  TrendingTopic,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { ConfigStore } from '../config/config-store.service.js';
import { AttributeService } from './attributes/attribute.service.js';
import { CatalogService } from './catalogs/catalog.service.js';
import { CategoryService } from './categories/category.service.js';
import { CatalogItemsQueryDto, CatalogParamDto, CatalogItemResponse } from './dto/catalog.dto.js';
import {
  AttributeGroupResponse,
  CategoryResponse,
  ListAttributesQueryDto,
  ListCategoriesQueryDto,
  TopicResponse,
  TrendingTopicResponse,
} from './dto/taxonomy.dto.js';
import { CategoryNotFoundError } from './categories/category.service.js';
import { TopicService } from './topics/topic.service.js';
import { VenueTypeService } from './venue-types/venue-type.service.js';
import { VenueTypeListResponse } from './venue-types/venue-types.dto.js';

/** `GET /taxonomy/category-limit` — what the forms that pick categories cap at. */
export class CategoryLimitResponse {
  @ApiProperty({ minimum: 1, example: 3 }) maxPerBusiness!: number;
}

@ApiTags('taxonomy')
@Public()
@Controller({ path: 'taxonomy', version: '1' })
export class TaxonomyController {
  constructor(
    private readonly categories: CategoryService,
    private readonly topics: TopicService,
    private readonly attributes: AttributeService,
    private readonly catalogs: CatalogService,
    private readonly venueTypes: VenueTypeService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * TASK-271: the add form said "up to 10" while the listing refused a fourth
   * category. Forms read the cap from here, the same config row
   * (`catalog.max_categories_per_business`) the write enforces, so the two
   * cannot disagree again.
   */
  @Get('category-limit')
  @ApiOperation({ summary: 'How many categories one business listing may be filed under.' })
  @ApiOkResponse({ type: CategoryLimitResponse })
  async categoryLimit(): Promise<CategoryLimitResponse> {
    return { maxPerBusiness: await this.config.get('catalog.max_categories_per_business') };
  }

  @Get('venue-types')
  @ApiOperation({
    summary: 'The active venue types and their fields (TASK-240, `TAX-5`).',
    description:
      'What the Create Event form and the venue dashboard render their venue-type sections from.',
  })
  @ApiOkResponse({ type: VenueTypeListResponse })
  async venueTypeList(): Promise<VenueTypeList> {
    return { items: await this.venueTypes.listActive() };
  }

  @Get('categories')
  @ApiOperation({
    summary: 'The category hierarchy for one kind.',
    description:
      '`tree=true` nests the result; the flat form is the same rows and `buildCategoryTree` in ' +
      '`@jeiger/contracts` is what nests them, so a client and the server cannot disagree about ' +
      'what a child is.',
  })
  @ApiOkResponse({ type: [CategoryResponse] })
  async categoryList(@Query() query: ListCategoriesQueryDto): Promise<Category[] | CategoryNode[]> {
    const filter = {
      kind: query.kind,
      status: 'active' as const,
      ...(query.parentId === undefined ? {} : { parentId: query.parentId }),
    };
    return query.tree === true ? this.categories.tree(filter) : this.categories.list(filter);
  }

  @Get('topics')
  @ApiOperation({ summary: 'Every topic an event or group can be tagged with.' })
  @ApiOkResponse({ type: [TopicResponse] })
  async topicList(): Promise<Topic[]> {
    return (await this.topics.list()).filter((topic) => topic.status === 'active');
  }

  @Get('topics/trending')
  @ApiOperation({
    summary: 'What is trending, counted over the configured window.',
    description:
      'Counted from `topic_assignments` rather than stored: a `usage_count` column would have ' +
      'to be kept correct by every writer including the merge, and a count that is wrong is ' +
      'worse than a query that is cheap.',
  })
  @ApiOkResponse({ type: [TrendingTopicResponse] })
  async trending(): Promise<TrendingTopic[]> {
    return this.topics.trending();
  }

  @Get('attributes')
  @ApiOperation({
    summary: 'The attribute schema, optionally narrowed to one category’s families.',
    description: 'What P21 builds its filter panel from and what a listing form renders.',
  })
  @ApiOkResponse({ type: [AttributeGroupResponse] })
  async attributeTree(
    @Query() query: ListAttributesQueryDto,
  ): Promise<AttributeGroupWithAttributes[]> {
    // TASK-291: the category's families *and* only the attributes it is asked
    // about, over the category and its ancestors (`scopeAttributeTree`).
    const scope =
      query.categoryId === undefined
        ? undefined
        : await this.categories.attributeScope(query.categoryId);

    return this.attributes.tree({
      ...(scope === undefined ? {} : { scope }),
      status: 'active',
    });
  }

  @Get('catalogs/:catalog')
  @ApiOperation({
    summary: 'One content catalogue in one locale.',
    description:
      'Falls back once to `notification.default_locale` for any key the requested locale has ' +
      'no row for — one level, not a BCP-47 walk. The catalogues ship empty, so a fresh ' +
      'installation answers `[]` until an administrator writes the copy.',
  })
  @ApiOkResponse({ type: [CatalogItemResponse] })
  @ApiNotFoundResponse({ description: 'No such catalogue.' })
  async catalogItems(
    @Param() params: CatalogParamDto,
    @Query() query: CatalogItemsQueryDto,
  ): Promise<CatalogItem[]> {
    return this.catalogs.items(params.catalog, query.locale);
  }

  @Get('categories/:id')
  @ApiOperation({ summary: 'One category.' })
  @ApiOkResponse({ type: CategoryResponse })
  @ApiNotFoundResponse({ description: 'No such category.' })
  async category(@Param('id') id: string): Promise<Category> {
    try {
      const category = await this.categories.get(id);
      // A disabled category is not served here, for the reason in the header.
      if (category.status !== 'active') throw new CategoryNotFoundError(id);
      return category;
    } catch (error) {
      if (error instanceof CategoryNotFoundError) throw new NotFoundException(error.message);
      throw error;
    }
  }
}
