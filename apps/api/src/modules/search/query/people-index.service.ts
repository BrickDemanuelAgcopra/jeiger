/**
 * `PEOPLE_INDEX`, answered from `people_index` alone. See the port.
 */

import { Injectable } from '@nestjs/common';

import { SearchIndexService, type SearchHits } from '../index/search-index.service.js';
import type { PeopleIndexPort } from './people-index.port.js';

@Injectable()
export class PeopleIndexService implements PeopleIndexPort {
  constructor(private readonly index: SearchIndexService) {}

  async search(body: Record<string, unknown>): Promise<SearchHits> {
    return this.index.search(['people'], body);
  }
}
