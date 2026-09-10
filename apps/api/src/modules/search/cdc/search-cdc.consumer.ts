/**
 * Change-data-capture into OpenSearch (PDD §11).
 *
 * "Change-data-capture via domain events (`business.updated`,
 * `product.updated`, `event.published`, `profile.updated`) → indexer workers
 * upsert documents", plus `group.updated`, which the P21 prompt names beside
 * them.
 *
 * Five one-line handlers over one shared path, because from here the five
 * events are the same instruction: *this entity changed, ask its owner what it
 * looks like now.* They are separate methods rather than one handler on five
 * decorators because `@OnDomainEvent` takes a single name — and because
 * grouping them on one class is what makes them **one consumer group**, so five
 * replicas of the indexer share the work rather than each doing all of it.
 *
 * ## Every subscription ships now, including the three with no publisher
 *
 * `group.updated`, `event.published` and `profile.updated` have no producer
 * until P42, P43 and P65. Subscribing now is not premature: a consumer group is
 * created at the position the stream is *at when it is created*, so an indexer
 * that first subscribed on the day groups shipped would miss every group
 * created before its first boot. The cost of being early is a consumer group
 * with an empty pending list.
 *
 * ## Two things make a handler do nothing, and neither is a failure
 *
 * `search.index_rules` turning a type off, and no module having registered a
 * document source for it. Both acknowledge the message: an event dropped
 * because its index is disabled must not be redelivered forever, and a full
 * reindex is what repopulates the index when the administrator turns it back
 * on.
 *
 * ## Everything else propagates
 *
 * A rejected document, an unreachable cluster, a source that threw — the
 * handler lets it out, which leaves the message unacknowledged and therefore
 * redelivered, and after `MAX_DELIVERY_ATTEMPTS` dead-lettered. That is the
 * opposite of the fire-and-forget rule the *publishers* follow, and
 * deliberately: a lost publish costs a stale document until the next reindex,
 * while a swallowed consume costs the same staleness *with nothing recording
 * that it happened*.
 *
 * ## A taxonomy change is not here
 *
 * `taxonomy.updated` is deliberately not subscribed. Renaming a category
 * changes `categoryLabels` on every document filed under it, and reacting to
 * one event by rewriting a hundred thousand documents inside a CDC handler
 * would be an unbounded job on a path that must stay small. It is a reindex,
 * which `/admin/search/reindex` runs — the same answer a synonym change gets,
 * and for the same reason. ADR-028.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, SearchEntityType } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { SearchDocumentRegistry } from '../index/document-source.registry.js';
import { SearchIndexService } from '../index/search-index.service.js';

@Injectable()
export class SearchCdcConsumer {
  private readonly logger = new Logger(SearchCdcConsumer.name);

  constructor(
    private readonly registry: SearchDocumentRegistry,
    private readonly index: SearchIndexService,
    private readonly config: ConfigStore,
  ) {}

  @OnDomainEvent('business.updated')
  async onBusinessUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('business', envelope);
  }

  @OnDomainEvent('product.updated')
  async onProductUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('product', envelope);
  }

  @OnDomainEvent('group.updated')
  async onGroupUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('group', envelope);
  }

  @OnDomainEvent('event.published')
  async onEventPublished(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('event', envelope);
  }

  @OnDomainEvent('profile.updated')
  async onProfileUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('people', envelope);
  }

  /**
   * Ask the owning module for the document and write, or delete.
   *
   * Public so the unit tests can drive it directly; the decorated methods
   * exist to name which stream each one reads.
   *
   * The id comes from `envelope.subject.id` rather than from the payload. Every
   * CDC event's subject *is* the entity that changed — that is what a subject
   * means — and reading it from the envelope means a payload gaining a field
   * cannot break the indexer.
   */
  async reindexSubject(index: SearchEntityType, envelope: DomainEventEnvelope): Promise<void> {
    const rules = await this.config.get('search.index_rules');
    if (!rules[index]) return;

    const source = this.registry.sourceFor(index);
    if (source === undefined) return;

    const id = envelope.subject.id;
    const [document] = await source.load([id]);

    if (document == null) {
      await this.index.remove(index, id);
      this.logger.debug(`Removed ${index} ${id} from the index (${envelope.name})`);
      return;
    }

    await this.index.upsert(index, document);
    this.logger.debug(`Indexed ${index} ${id} (${envelope.name})`);
  }
}
