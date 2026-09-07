/* oxlint-disable no-await-in-loop -- templates are applied in declared order so
   a higher-priority one cannot briefly lose to a lower-priority one mid-run. */
/**
 * Puts the index templates that govern mappings and settings.
 *
 * Templates rather than explicit `indices.create` calls: the indexer (P21)
 * creates dated indexes and moves an alias, and a template is what makes a
 * newly created index inherit the right mapping without the indexer having to
 * carry a copy of it.
 *
 * The registry below is empty on purpose. Mappings are a search design decision
 * — analyzers, `geo_point` fields, the `dense_vector` dimensionality for
 * SRCH-2's hybrid scoring — and PDD §11 assigns them to the `search` module's
 * own prompt. Inventing a mapping here would fix an embedding dimension before
 * the model that produces it has been chosen.
 *
 * `putIndexTemplate` is idempotent, so running this at every boot is safe and
 * is what keeps a rolled-back deployment's template from lingering.
 */

import { Logger } from '@nestjs/common';

import { indexPattern, indexTemplateName, type SearchIndex } from './index-names.js';

/** The body of one index template, minus the parts derived from the prefix. */
export interface IndexTemplateDefinition {
  readonly index: SearchIndex;
  /** Higher wins when two templates match the same index. */
  readonly priority: number;
  readonly template: {
    readonly settings?: Record<string, unknown>;
    readonly mappings?: Record<string, unknown>;
  };
}

/** Populated by P21 · TASK-021 (`search` module + `indexer` worker). */
export const INDEX_TEMPLATES: readonly IndexTemplateDefinition[] = [];

/** What the runner needs from the OpenSearch client. */
export interface IndexTemplateClient {
  indices: {
    putIndexTemplate(params: { name: string; body: Record<string, unknown> }): Promise<unknown>;
  };
}

export class IndexTemplateRunner {
  private readonly logger = new Logger(IndexTemplateRunner.name);

  constructor(
    private readonly client: IndexTemplateClient,
    private readonly prefix: string,
  ) {}

  /** @returns the template names written, in order. */
  async run(definitions: readonly IndexTemplateDefinition[] = INDEX_TEMPLATES): Promise<string[]> {
    const written: string[] = [];

    for (const definition of definitions) {
      const name = indexTemplateName(this.prefix, definition.index);
      await this.client.indices.putIndexTemplate({
        name,
        body: {
          index_patterns: [indexPattern(this.prefix, definition.index)],
          priority: definition.priority,
          template: definition.template,
        },
      });
      written.push(name);
    }

    if (written.length > 0) this.logger.log(`Index templates applied: ${written.join(', ')}`);
    return written;
  }
}
