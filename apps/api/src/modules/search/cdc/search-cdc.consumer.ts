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
 * ## The sixth subscription is `review.created`, and it is the odd one
 *
 * The five above name the entity that changed as their *subject*. A review's
 * subject is the review, so `onReviewCreated` reads the reviewed entity out of
 * the payload instead — see its own comment.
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
import {
  isSearchEntityType,
  type DomainEventEnvelope,
  type SearchEntityType,
} from '@jeiger/contracts';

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

  /**
   * A listing, and then every document that depends on it (PRD §12 q69,
   * TASK-257): a product is searchable only while its listing is `published`,
   * so restoring a removed listing changed its products' documents without
   * writing a product row, and they stayed out of search until a reindex.
   */
  @OnDomainEvent('business.updated')
  async onBusinessUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('business', envelope);
    await this.reindexDependents('business', envelope);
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

  /*
   * P43. An edit to a live event, and its cancellation. Both only ever *reindex*:
   * `EventSearchContributor.load` decides whether the document survives, so a
   * cancellation arriving here deletes it without this consumer knowing what a
   * cancellation is.
   */
  @OnDomainEvent('event.updated')
  async onEventUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('event', envelope);
  }

  @OnDomainEvent('event.cancelled')
  async onEventCancelled(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('event', envelope);
  }

  @OnDomainEvent('profile.updated')
  async onProfileUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexSubject('people', envelope);
  }

  /*
   * P65 · `DATE-2`. Three more things move a candidate document without a
   * profile write: Date Mode (the document is deleted or restored), a plan
   * change (`attributes.bool.priority` is `fast_track`, read at index time)
   * and the person's own dating filters (their age band and seeking answer
   * are what the mutual-fit filter reads). Each names the account either as
   * its subject or in its payload; `accountOf` accepts both shapes, the
   * `SubscriptionChangedListener` reading, so this consumer is not the reason
   * a publisher's envelope has to be one particular way.
   */
  @OnDomainEvent('user.mode_changed')
  async onModeChanged(envelope: DomainEventEnvelope): Promise<void> {
    const payload = envelope.payload as { mode?: unknown } | null | undefined;
    if (payload?.mode !== 'dating') return;
    await this.reindexAccount(envelope);
  }

  @OnDomainEvent('subscription.changed')
  async onSubscriptionChanged(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexAccount(envelope);
  }

  @OnDomainEvent('dating.preferences_updated')
  async onDatingPreferencesUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexAccount(envelope);
  }

  /*
   * P71 · `DATE-7`. A snooze hides the document (`searchable: false`, the
   * `'snooze'` visibility contributor) and waking restores it; Incognito is
   * decided per viewer at read time, and reindexing on it costs one write.
   */
  @OnDomainEvent('dating.visibility_changed')
  async onDatingVisibilityChanged(envelope: DomainEventEnvelope): Promise<void> {
    await this.reindexAccount(envelope);
  }

  /** Reindex the person an account-scoped event is about. */
  private async reindexAccount(envelope: DomainEventEnvelope): Promise<void> {
    const userId = accountOf(envelope);
    if (userId === undefined) {
      this.logger.warn(`${envelope.name} ${envelope.id} named no account; nothing to reindex`);
      return;
    }
    await this.reindexSubject('people', { ...envelope, subject: { type: 'user', id: userId } });
  }

  /**
   * A new review changed the rating on a card (`REV-1`, `BIZ-6`).
   *
   * The sixth subscription, and the only one whose subject is **not** the thing
   * to reindex: `review.created`'s subject is a review, and the document that
   * has to be rewritten belongs to the business, product, event or group it is
   * about. So this handler reads the entity out of the payload — which is why
   * `ReviewEvents` puts it there rather than leaving a consumer holding a
   * review id it can do nothing with.
   *
   * Not every review entity is a search index: `group` and `event` become one
   * at P42 and P43, and `SEARCH_ENTITY_TYPES` is what says so. A payload naming
   * one that is not indexed acknowledges and does nothing, which is the same
   * answer `search.index_rules` gives for a type an administrator turned off.
   *
   * **Only on the first review**, because that is when the event fires. An edit
   * moves the aggregate without one, so a rating a person changed reaches the
   * index on the next write to that entity or the next reindex. That is
   * deliberate: making every edit a document rewrite would put an unbounded
   * fan-out on a path that must stay small, and a stale *average* is a
   * different order of wrong from a stale listing. ADR-029.
   */
  @OnDomainEvent('review.created')
  async onReviewCreated(envelope: DomainEventEnvelope): Promise<void> {
    const payload = envelope.payload as { entityType?: unknown; entityId?: unknown } | null;
    const entityType = payload?.entityType;
    const entityId = payload?.entityId;

    if (typeof entityType !== 'string' || typeof entityId !== 'string') {
      this.logger.warn(`review.created ${envelope.id} named no entity; nothing to reindex`);
      return;
    }
    if (!isSearchEntityType(entityType)) return;

    await this.reindexSubject(entityType, {
      ...envelope,
      subject: { type: entityType, id: entityId },
    });
  }

  /**
   * P87a · `EVT-10`. A campaign changed, and the thing it promotes may have
   * become — or stopped being — `featured`.
   *
   * The envelope's subject is the **campaign**, not the promoted thing, so this
   * is the `review.created` shape: the payload names what to reindex. Both ends
   * of a boost's life come through here — `approved` sets `featured`, and
   * `completed` (the `ads-flush` job, when the window closes), `cancelled` and
   * `suspended` clear it — so the signal is never left on by a timer nobody
   * ran.
   *
   * An auction campaign is skipped: bidding buys a slot, not a ranking, and
   * reindexing on every pause of every campaign would be a document rewrite per
   * advertiser decision.
   */
  @OnDomainEvent('ad_campaign.updated')
  async onAdCampaignUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const payload = envelope.payload as {
      kind?: unknown;
      subjectType?: unknown;
      subjectId?: unknown;
    } | null;
    if (payload?.kind === 'auction') return;

    const subjectType = payload?.subjectType;
    const subjectId = payload?.subjectId;
    if (typeof subjectType !== 'string' || typeof subjectId !== 'string') {
      this.logger.warn(`ad_campaign.updated ${envelope.id} named no subject; nothing to reindex`);
      return;
    }
    if (!isSearchEntityType(subjectType)) return;

    await this.reindexSubject(subjectType, {
      ...envelope,
      subject: { type: subjectType, id: subjectId },
    });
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
  /**
   * Rewrite the documents of every index that depends on `parent`'s subject.
   *
   * Bounded by the owner, not here: a listing holds at most
   * `product.max_per_business` products, which is what makes this fan-out
   * small enough for a CDC handler where a taxonomy rename's is not. One
   * `load` per dependent index, then a write or a delete per child, so an
   * archived product or one on a listing that left the directory is removed.
   */
  async reindexDependents(parent: SearchEntityType, envelope: DomainEventEnvelope): Promise<void> {
    const dependents = this.registry.dependentsOf(parent);
    if (dependents.length === 0) return;

    const rules = await this.config.get('search.index_rules');
    for (const { source, childrenOf } of dependents) {
      if (!rules[source.index]) continue;

      // oxlint-disable-next-line no-await-in-loop -- one dependent index today
      const ids = await childrenOf(envelope.subject.id);
      if (ids.length === 0) continue;
      // oxlint-disable-next-line no-await-in-loop
      const documents = await source.load(ids);

      for (const [position, id] of ids.entries()) {
        const document = documents[position];
        // oxlint-disable-next-line no-await-in-loop -- a bounded handful, in order
        await (document == null
          ? this.index.remove(source.index, id)
          : this.index.upsert(source.index, document));
      }
      this.logger.debug(
        `Reindexed ${ids.length} ${source.index} of ${parent} ${envelope.subject.id} (${envelope.name})`,
      );
    }
  }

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

/**
 * The account an account-scoped event is about: the subject when the subject
 * *is* the user, the payload's `userId` otherwise.
 */
function accountOf(envelope: DomainEventEnvelope): string | undefined {
  if (envelope.subject.type === 'user') return envelope.subject.id;
  const payload = envelope.payload as { userId?: unknown } | null | undefined;
  const userId = payload?.userId;
  return typeof userId === 'string' && userId.length > 0 ? userId : undefined;
}
