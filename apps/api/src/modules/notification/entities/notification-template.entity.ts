/**
 * `notification_templates(key, channel, locale, subject, body, deep_link_tpl,
 * enabled, sender, delay_policy, audience_rule, frequency_cap, throttle_json,
 * version)` — the P09 prompt's column list, `NOT-1`.
 *
 * The primary key is the triple **(key, channel, locale)**. That triple *is* the
 * identity of a template — "the English SMS for an OTP" — and making it the key
 * means two rows cannot fight over it, so the seeder and `/admin/…/templates`
 * both upsert with a plain `ON CONFLICT` rather than a read-then-write race.
 *
 * **`version` is a counter, not a history table.** The prompt asks for versioned
 * templates and `CFG-2` already requires every admin mutation to write an
 * immutable `admin_audit` row carrying `before` and `after` — which *is* the
 * history, in the one place an auditor already looks. A second table would be a
 * copy of it that can disagree with it. What `version` adds is the thing an
 * audit row cannot: a cheap identity for the *current* body, which the renderer
 * caches its compiled Handlebars against and a delivery log line records, so
 * "which wording did this user actually receive?" is answerable.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type {
  AudienceRule,
  DelayPolicy,
  FrequencyCap,
  NotificationChannel,
  ThrottleRule,
} from '@jeiger/contracts';

@Entity({ name: 'notification_templates' })
export class NotificationTemplate {
  /**
   * A `NotificationTemplateKey` from `@jeiger/contracts`. Not typed as one: the
   * column must be able to *hold* a row whose key has since left the catalogue
   * — after a rollback, say — so the admin console can show it and an
   * administrator can delete it. Everything that *fires* a trigger goes through
   * the catalogue.
   */
  @PrimaryColumn({ type: 'text' })
  key!: string;

  /** `email | sms | push | inbox`; a CHECK constraint mirrors the enum. */
  @PrimaryColumn({ type: 'text' })
  channel!: NotificationChannel;

  /** BCP-47. `notification.default_locale` is what a miss falls back to. */
  @PrimaryColumn({ type: 'text' })
  locale!: string;

  /** Empty for the channels that have no subject line. */
  @Column({ type: 'text', default: '' })
  subject!: string;

  /** Handlebars source; MJML for email when it opens with an `<mjml>` root. */
  @Column({ type: 'text', default: '' })
  body!: string;

  /**
   * A path, never a URL — the engine supplies the `jeiger://` and
   * `https://jeiger.com` halves (PDD §12). Nullable: most templates link
   * nowhere in particular.
   */
  @Column({ name: 'deep_link_tpl', type: 'text', nullable: true })
  deepLinkTpl!: string | null;

  /**
   * Off is the shipped state for every template whose copy belongs to a later
   * prompt, for the same reason a feature flag ships off: a template that has
   * never been fired must not start sending because a migration created it.
   */
  @Column({ type: 'boolean', default: false })
  enabled!: boolean;

  /** From-identity; `null` falls back to `EMAIL_FROM_ADDRESS` / the SMS service. */
  @Column({ type: 'text', nullable: true })
  sender!: string | null;

  /**
   * `{kind:'immediate'}` by default. `NOT NULL` with a default rather than
   * nullable: "no delay policy" and "send immediately" are the same state, and
   * two spellings of one state is a bug waiting for the reader who checks only
   * one of them.
   */
  @Column({ name: 'delay_policy', type: 'jsonb', default: () => `'{"kind":"immediate"}'::jsonb` })
  delayPolicy!: DelayPolicy;

  /** `{}` means "every recipient the trigger named", for the same reason. */
  @Column({ name: 'audience_rule', type: 'jsonb', default: () => `'{}'::jsonb` })
  audienceRule!: AudienceRule;

  /** Per recipient. `null` is uncapped — here a null genuinely means "no rule". */
  @Column({ name: 'frequency_cap', type: 'jsonb', nullable: true })
  frequencyCap!: FrequencyCap;

  /** Per template, across all recipients. `null` is unthrottled. */
  @Column({ name: 'throttle_json', type: 'jsonb', nullable: true })
  throttle!: ThrottleRule;

  /** Bumped on every admin write; 0 for a seeded row nobody has edited. */
  @Column({ type: 'integer', default: 0 })
  version!: number;

  /**
   * The admin who last wrote this row. Nullable because the seed writes every
   * catalogued template and no human did that — recording a system user id that
   * does not exist in `users` would be a lie the audit log would then repeat.
   */
  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
