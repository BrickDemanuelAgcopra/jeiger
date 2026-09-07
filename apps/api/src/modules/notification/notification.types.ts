/**
 * The notification engine's boundary: what other modules see, and what it
 * throws.
 *
 * `NotificationSender` is deliberately **one method**. Every module from P10
 * onward announces something — a verification link, an invitation, an RPS
 * result — and the whole of what it needs to say is "this happened, to these
 * people, with these values". Everything after that (which channels, which
 * locale, whether the user opted out, which provider, when) is the engine's, and
 * an interface that let a caller choose a channel would put those decisions back
 * in twenty modules where an administrator cannot reach them.
 *
 * Declared as an interface for the same reason `ConfigReader` and `FlagsReader`
 * are: a module in a later prompt depends on the capability rather than on this
 * folder's class (CLAUDE.md, Backend), and a unit test elsewhere supplies a
 * two-line stub instead of a Redis, a Postgres and an SMTP server.
 */

import type {
  DeliveryOutcome,
  NotificationCategory,
  NotificationChannel,
  NotificationTemplateRecord,
} from '@jeiger/contracts';

/**
 * Who a message is going to.
 *
 * A recipient is *not* required to be a user: an event invitation goes to an
 * email address that has no account (`CS-5`), and the engine has to be able to
 * say so rather than making every caller invent a placeholder id. What that
 * costs is that a recipient with no `userId` has no preferences and no inbox —
 * both are per user — so the engine skips those steps for them rather than
 * guessing.
 *
 * `country`, `locale` and `userType` are what the template's `audience_rule`
 * matches on; a rule that names a dimension the recipient cannot answer does not
 * match, exactly as flag targeting works.
 */
export interface NotificationRecipient {
  readonly userId?: string | undefined;
  readonly email?: string | undefined;
  /** E.164. */
  readonly phone?: string | undefined;
  /** Device tokens for the push channel; P34 populates them. */
  readonly pushTokens?: readonly string[] | undefined;
  /** BCP-47; the locale the template is looked up at. */
  readonly locale?: string | undefined;
  /** ISO-3166-1 alpha-2. */
  readonly country?: string | undefined;
  readonly userType?: 'consumer' | 'business' | 'organizer' | undefined;
  readonly displayName?: string | undefined;
}

/** What a module hands the engine. */
export interface NotificationTrigger {
  /** A `NotificationTemplateKey`. */
  readonly templateKey: string;
  readonly recipients: readonly NotificationRecipient[];
  /**
   * The Handlebars values. Every variable the catalogue declares must be
   * present, or the trigger is refused — an email that says "Your code is ."
   * is worse than a failed job, because nobody finds out.
   */
  readonly variables?: Readonly<Record<string, unknown>>;
  /**
   * Makes the whole trigger idempotent: it becomes the BullMQ job id, so a
   * redelivered domain event or a retried HTTP request enqueues once (ADR-003
   * makes every consumer at-least-once). Strongly recommended, and required in
   * practice by anything that reacts to a stream.
   */
  readonly idempotencyKey?: string;
  /** Threads this send onto the user action that caused it (PDD §17). */
  readonly correlationId?: string;
  /**
   * Narrow the fan-out to specific channels. For the rare caller that genuinely
   * knows — the OTP resend button, which is an SMS and nothing else. Omitted
   * means "every channel the template has a row for".
   */
  readonly channels?: readonly NotificationChannel[];
}

/** What `NotificationsService.trigger` answers with. */
export interface TriggerResult {
  /** Correlates every channel's log line and the inbox row. */
  readonly notificationId: string;
  /** How many channel jobs were enqueued. Zero is a legitimate answer. */
  readonly enqueued: number;
}

export interface NotificationSender {
  /**
   * Announce something. Resolves once the work is *enqueued*, not once it is
   * delivered — the caller is usually inside a request or a transaction, and
   * waiting on an SMTP handshake there is how a checkout times out.
   */
  trigger(trigger: NotificationTrigger): Promise<TriggerResult>;
}

/**
 * A trigger naming a key that is not in `NOTIFICATION_TEMPLATES`.
 *
 * Refusing is the point, exactly as it is for an uncatalogued flag: the
 * catalogue ships with the code that fires the trigger, so an uncatalogued key
 * is a typo or a row left behind by a rollback. Sending it would produce a
 * message nobody can find the source of.
 */
export class TemplateNotCataloguedError extends Error {
  constructor(readonly templateKey: string) {
    super(
      `"${templateKey}" is not a catalogued notification template. A template ships with the ` +
        'code that fires it (see NOTIFICATION_TEMPLATES in @jeiger/contracts).',
    );
    this.name = 'TemplateNotCataloguedError';
  }
}

/** A trigger whose variables do not cover what the catalogue declares. */
export class TemplateVariablesMissingError extends Error {
  constructor(
    readonly templateKey: string,
    readonly missing: readonly string[],
  ) {
    super(
      `Template "${templateKey}" needs variables this trigger did not supply: ${missing.join(', ')}.`,
    );
    this.name = 'TemplateVariablesMissingError';
  }
}

/** One stored row, as `/admin/notifications/templates` renders it. */
export interface TemplateRow extends NotificationTemplateRecord {
  readonly key: string;
  readonly channel: NotificationChannel;
  readonly locale: string;
  readonly version: number;
  readonly updatedBy: string | null;
  readonly updatedAt: string;
}

/**
 * One channel job, as it travels on the `notification-<channel>` queue.
 *
 * Fully rendered before it is enqueued, deliberately. The alternative — enqueue
 * the template key and render in the channel worker — would let an administrator
 * editing copy change a message that was already promised to a user, and would
 * make a job that outlives a template deletion unsendable. What is on the queue
 * is what the recipient will receive.
 */
export interface ChannelJob {
  readonly notificationId: string;
  readonly templateKey: string;
  readonly templateVersion: number;
  readonly category: NotificationCategory;
  readonly channel: NotificationChannel;
  readonly locale: string;
  readonly recipient: NotificationRecipient;
  readonly subject: string;
  readonly body: string;
  /** `null` when the template carries no deep link. */
  readonly linkWeb: string | null;
  readonly linkApp: string | null;
  /** The from-identity the template chose, or `null` for the default. */
  readonly sender: string | null;
  readonly correlationId?: string | undefined;
}

/** What one delivery attempt produced, before it reaches the log. */
export interface DeliveryResult {
  readonly outcome: DeliveryOutcome;
  /** Which adapter answered — `smtp`, `sendgrid`, `brevo`, `twilio`, `inbox`. */
  readonly provider: string;
  readonly providerMessageId?: string | undefined;
  readonly error?: string | undefined;
}
