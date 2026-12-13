/**
 * `GET /product-types` — the product types a category offers, with their
 * specification fields (TASK-292 · `BIZ-12` A, PDD §8.15).
 *
 * Public, like `GET /taxonomy/categories`: the types are reference data the
 * dashboard's product editor draws its "Product type" box and fields from, and
 * nothing in them is about anybody.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { ProductTypePageResponse, ProductTypeQueryDto } from './dto/product.dto.js';
import { ProductTypeService } from './product-type.service.js';

@ApiTags('products')
@Controller({ path: 'product-types', version: '1' })
export class ProductTypesController {
  constructor(private readonly types: ProductTypeService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'The active product types, or those offered for a category.',
    description:
      'With `categoryId`, the types linked to that category or to its root (a root covers its ' +
      'kinds), each with its fields in form order.',
  })
  @ApiOkResponse({ type: ProductTypePageResponse })
  async list(@Query() query: ProductTypeQueryDto): Promise<ProductTypePageResponse> {
    return { items: await this.types.list(query.categoryId) };
  }
}
