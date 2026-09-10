/**
 * The OpenSearch client and the index names this deployment owns (ADR-004).
 *
 * The client is stateless HTTP, so there is nothing to connect at boot — but
 * the index templates do need writing, and doing that at bootstrap keeps a
 * fresh cluster and a rolled-back deployment converging on the mappings the
 * running code expects. A failure is logged and does not stop boot: readiness
 * is what gates traffic.
 */

import { Client } from '@opensearch-project/opensearch';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { EnvService } from '../../env/env.service.js';
import { indexName, indexPattern, indexTemplateName, type SearchIndex } from './index-names.js';
import { IndexTemplateRunner, type IndexTemplateClient } from './index-template.runner.js';

@Injectable()
export class OpenSearchService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OpenSearchService.name);
  readonly client: Client;
  private readonly prefix: string;

  constructor(env: EnvService) {
    this.prefix = env.get('OPENSEARCH_INDEX_PREFIX');
    this.client = new Client({
      node: env.get('OPENSEARCH_URL'),
      auth: {
        username: env.get('OPENSEARCH_USERNAME'),
        password: env.get('OPENSEARCH_PASSWORD'),
      },
      // Local and CI run the security plugin's self-signed demo certificates.
      // The flag is an explicit env value rather than an `isProduction` check
      // so that turning verification off is visible in a deployment's config.
      ssl: { rejectUnauthorized: env.get('OPENSEARCH_TLS_REJECT_UNAUTHORIZED') },
      // The indexer retries at the job level; a client-level retry on a write
      // that already partially applied would duplicate documents.
      maxRetries: 1,
      requestTimeout: 10_000,
    });
  }

  /** The prefixed name of one index — the only way to address an index. */
  nameOf(index: SearchIndex): string {
    return indexName(this.prefix, index);
  }

  /**
   * The prefixed name of the index template that governs it.
   *
   * Here rather than derived by the caller for the reason `nameOf` is: the
   * prefix is deliberately not exported, so that nothing outside this file can
   * assemble a name — and a caller that had to build a template name by hand
   * would be a caller that could build it wrong for exactly one environment.
   */
  templateNameOf(index: SearchIndex): string {
    return indexTemplateName(this.prefix, index);
  }

  /** The pattern that template claims — `<name>*`, so dated indexes inherit it. */
  patternOf(index: SearchIndex): string {
    return indexPattern(this.prefix, index);
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      const runner = new IndexTemplateRunner(
        this.client as unknown as IndexTemplateClient,
        this.prefix,
      );
      await runner.run();
    } catch (error) {
      this.logger.error(
        `Could not apply OpenSearch index templates: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
