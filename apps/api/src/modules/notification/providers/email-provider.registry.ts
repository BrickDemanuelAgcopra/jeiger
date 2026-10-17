/* oxlint-disable no-await-in-loop -- failover is sequential by definition: the
   second provider is only tried because the first one failed. */
/**
 * Failover across the email adapters — the P09 prompt's "SendGrid **and** Brevo
 * (failover order in config)".
 *
 * **Credentials decide availability; configuration decides order.** Those are
 * two different questions and conflating them is how a deployment ends up with a
 * provider that is first in the order and has no API key.
 *
 *  1. An adapter is *available* when `isConfigured()` — its credential env is
 *     present. That is a deployment fact and cannot be changed from an admin
 *     console.
 *  2. `notification.email_provider_order` (a `config` row, resolvable per brand)
 *     gives the order. Names in it that are not available are skipped.
 *  3. If that leaves nothing, `EMAIL_PROVIDER` — the deployment's own declared
 *     provider — is used if *it* is available. The default order has put
 *     `smtp` first since TASK-112 (SES in staging and prod, Mailpit locally);
 *     this is what still sends when a row leaves `smtp` out — a brand
 *     override, or a database whose row predates that — and neither SendGrid
 *     nor Brevo has a key.
 *
 * **Failover is per message, and only over a throw.** The first available
 * adapter is tried; if it throws, the next is tried, and so on. A vendor that
 * *accepted* the message is done — there is no re-send on a 202. If every
 * adapter throws, `AllProvidersFailedError` carries all of their reasons and the
 * BullMQ retry takes over, which is what turns "SendGrid is down for ninety
 * seconds" into a delivery rather than a dead letter.
 *
 * The order is resolved per send rather than cached, because it is a `ConfigStore`
 * read — one Redis `MGET` that is already cached there — and caching it a second
 * time here would mean an operator changing the order during an incident waits
 * for a TTL nobody can see.
 *
 * **P91c: the provider registry (ADR-120).** The config order is still the
 * primary list; `IntegrationRegistry.order('email', …)` drops a provider an
 * administrator **disabled** and appends the enabled ones given a failover
 * **priority** (none by default, so nothing changes until somebody writes
 * one). Each adapter is asked `acquire()` — its per-minute ceiling — before
 * it is tried, and a refusal is a skip like a throw; every failure is written
 * to the integration error log as a code.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { integrationProviderKeyOf, type IntegrationProviderKey } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  IntegrationRegistry,
  type IntegrationGate,
} from '../../config/integrations/integration-registry.service.js';
import { EnvService } from '../../../env/env.service.js';
import { NotificationMetrics } from '../notification-metrics.js';
import {
  AllProvidersFailedError,
  NoProviderConfiguredError,
  type EmailProvider,
  type OutboundEmail,
} from './provider.types.js';

/** What a successful send reports back to the pipeline. */
export interface EmailSendOutcome {
  readonly provider: string;
  readonly messageId?: string | undefined;
}

@Injectable()
export class EmailProviderRegistry {
  private readonly logger = new Logger(EmailProviderRegistry.name);
  private readonly byName: ReadonlyMap<string, EmailProvider>;

  constructor(
    private readonly env: EnvService,
    private readonly config: ConfigStore,
    private readonly metrics: NotificationMetrics,
    providers: readonly EmailProvider[],
    @Inject(IntegrationRegistry) private readonly integrations: IntegrationGate,
  ) {
    this.byName = new Map(providers.map((provider) => [provider.name, provider]));
  }

  /**
   * The adapters that will actually be tried, in order.
   *
   * Exported behaviour rather than a private detail: the admin console's
   * "Integrations" screen (feature map §36, "provider priority") shows it, and
   * an operator diagnosing "why did this go out through Brevo?" asks exactly
   * this question.
   */
  async chain(brandId?: string): Promise<readonly EmailProvider[]> {
    const order = await this.config.get(
      'notification.email_provider_order',
      brandId === undefined ? {} : { brandId },
    );

    const keys = await this.integrations.order(
      'email',
      order.flatMap((name) => keyOf(name) ?? []),
    );
    const chain = keys
      .map((key) => this.byName.get(key.slice('email.'.length)))
      .filter((provider): provider is EmailProvider => provider !== undefined)
      .filter((provider) => provider.isConfigured());

    if (chain.length > 0) return chain;

    // Nothing in the configured order has credentials. Fall back to the
    // provider this deployment declares — locally, `smtp` → Mailpit — unless
    // an administrator disabled it.
    const declared = this.byName.get(this.env.get('EMAIL_PROVIDER'));
    const declaredKey = declared === undefined ? undefined : keyOf(declared.name);
    return declared !== undefined &&
      declared.isConfigured() &&
      (declaredKey === undefined || (await this.integrations.isEnabled(declaredKey)))
      ? [declared]
      : [];
  }

  /**
   * Send through the first adapter that succeeds.
   *
   * @throws {NoProviderConfiguredError} when nothing is available — unrecoverable,
   * so the processor dead-letters it rather than retrying five times.
   * @throws {AllProvidersFailedError} when every available adapter threw.
   */
  async send(message: OutboundEmail, brandId?: string): Promise<EmailSendOutcome> {
    const chain = await this.chain(brandId);
    if (chain.length === 0) throw new NoProviderConfiguredError('email');

    const failures: { provider: string; error: string }[] = [];

    for (const provider of chain) {
      const key = keyOf(provider.name);
      if (key !== undefined && !(await this.integrations.acquire(key))) {
        // Over its per-minute ceiling: a skip, like a failure, so the next
        // provider takes the message.
        this.logger.warn(`email provider ${provider.name} is at its rate limit, trying the next`);
        await this.integrations.recordError(key, 'send', 'rate_limited');
        failures.push({ provider: provider.name, error: 'rate_limited' });
        continue;
      }
      const startedAt = Date.now();
      try {
        const result = await provider.send(message);
        this.metrics.recordProviderDuration(Date.now() - startedAt, {
          channel: 'email',
          provider: provider.name,
          outcome: 'sent',
        });
        if (failures.length > 0) {
          this.logger.warn(
            `email delivered through ${provider.name} after ${failures.length} failed ` +
              `provider(s): ${failures.map((failure) => failure.provider).join(', ')}`,
          );
        }
        return { provider: provider.name, messageId: result.messageId };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.metrics.recordProviderDuration(Date.now() - startedAt, {
          channel: 'email',
          provider: provider.name,
          outcome: 'failed',
        });
        // Recorded so the "delivery success by provider" dashboard shows the
        // failed attempt against the provider that failed, not against the one
        // that rescued it.
        this.metrics.recordDelivery({
          channel: 'email',
          provider: provider.name,
          outcome: 'failed',
          template: 'provider_attempt',
        });
        this.logger.warn(`email provider ${provider.name} failed, trying the next: ${reason}`);
        if (key !== undefined) await this.integrations.recordError(key, 'send', error);
        failures.push({ provider: provider.name, error: reason });
      }
    }

    throw new AllProvidersFailedError('email', failures);
  }
}

function keyOf(name: string): IntegrationProviderKey | undefined {
  return integrationProviderKeyOf('email', name);
}
