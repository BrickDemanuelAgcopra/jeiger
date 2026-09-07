/**
 * Request and response shapes for `/me/notifications`,
 * `/me/notification-preferences`, `/admin/notifications/templates` and the
 * unsubscribe endpoint.
 *
 * `class-validator` DTOs at the Nest boundary (CLAUDE.md, Validation) checking
 * the *envelope* — is this a catalogued template, a known channel, a legal
 * locale — while the three admin-editable JSON objects are checked by the zod
 * schemas the Super Admin console validates against before it sends. Expressing
 * a discriminated union and two conditional objects as decorators would be a
 * second, subtly different copy of rules that already exist in
 * `@jeiger/contracts`.
 *
 * The response classes matter as much as the request ones: they are what the
 * OpenAPI document is generated from, and what a contract test asserts against.
 */

import {
  AudienceRuleSchema,
  DelayPolicySchema,
  FrequencyCapSchema,
  LocaleSchema,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  ThrottleRuleSchema,
  isNotificationTemplateKey,
  type AudienceRule,
  type DelayPolicy,
  type FrequencyCap,
  type NotificationCategory,
  type NotificationChannel,
  type ThrottleRule,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

import type { z } from 'zod';

/** Turns one zod schema into a `class-validator` constraint, once. */
function zodConstraint(schema: z.ZodType, label: string) {
  return {
    validate(value: unknown): boolean {
      return schema.safeParse(value).success;
    },
    defaultMessage(args: ValidationArguments): string {
      const parsed = schema.safeParse(args.value);
      /* c8 ignore next -- defaultMessage only runs after validate() failed. */
      if (parsed.success) return `${args.property} is not a valid ${label}`;
      return parsed.error.issues
        .map((issue) =>
          issue.path.length === 0
            ? `${args.property} ${issue.message}`
            : `${args.property}.${issue.path.join('.')} ${issue.message}`,
        )
        .join('; ');
    },
  };
}

@ValidatorConstraint({ name: 'isTemplateKey' })
export class IsTemplateKeyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isNotificationTemplateKey(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a catalogued notification template`;
  }
}

@ValidatorConstraint({ name: 'isLocale' })
export class IsLocaleConstraint implements ValidatorConstraintInterface {
  private readonly delegate = zodConstraint(LocaleSchema, 'BCP-47 language tag');
  validate = this.delegate.validate;
  defaultMessage = this.delegate.defaultMessage;
}

@ValidatorConstraint({ name: 'isDelayPolicy' })
export class IsDelayPolicyConstraint implements ValidatorConstraintInterface {
  private readonly delegate = zodConstraint(DelayPolicySchema, 'delay policy');
  validate = this.delegate.validate;
  defaultMessage = this.delegate.defaultMessage;
}

@ValidatorConstraint({ name: 'isAudienceRule' })
export class IsAudienceRuleConstraint implements ValidatorConstraintInterface {
  private readonly delegate = zodConstraint(AudienceRuleSchema, 'audience rule');
  validate = this.delegate.validate;
  defaultMessage = this.delegate.defaultMessage;
}

@ValidatorConstraint({ name: 'isFrequencyCap' })
export class IsFrequencyCapConstraint implements ValidatorConstraintInterface {
  private readonly delegate = zodConstraint(FrequencyCapSchema, 'frequency cap');
  validate = this.delegate.validate;
  defaultMessage = this.delegate.defaultMessage;
}

@ValidatorConstraint({ name: 'isThrottleRule' })
export class IsThrottleRuleConstraint implements ValidatorConstraintInterface {
  private readonly delegate = zodConstraint(ThrottleRuleSchema, 'throttle rule');
  validate = this.delegate.validate;
  defaultMessage = this.delegate.defaultMessage;
}

/*
 * ---------------------------------------------------------------------------
 * /me/notifications
 * ---------------------------------------------------------------------------
 */

export class InboxQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  /**
   * Keyset cursor, not an offset: the inbox grows at the top while it is being
   * read, and `OFFSET 20` on a list that gained three rows shows three items
   * twice.
   */
  @ApiPropertyOptional({
    description: 'Return items created strictly before this instant (the previous page’s cursor).',
    example: '2026-09-07T10:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  before?: string;
}

export class InboxItemResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'account.registration' }) templateKey!: string;
  @ApiProperty({ enum: NOTIFICATION_CATEGORIES }) category!: NotificationCategory;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ nullable: true, example: 'https://jeiger.app/profile/edit' })
  linkWeb!: string | null;
  @ApiProperty({ nullable: true, example: 'jeiger://profile/edit' })
  linkApp!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ nullable: true }) readAt!: string | null;
}

export class InboxPageResponse {
  @ApiProperty({ type: [InboxItemResponse] }) items!: InboxItemResponse[];
  @ApiProperty({ description: 'Total unread items, for the badge.' }) unread!: number;
  @ApiProperty({ nullable: true, description: 'Pass as `before` for the next page.' })
  nextCursor!: string | null;
}

export class InboxItemParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

/*
 * ---------------------------------------------------------------------------
 * /me/notification-preferences
 * ---------------------------------------------------------------------------
 */

export class NotificationPreferenceDto {
  @ApiProperty({ enum: NOTIFICATION_CATEGORIES })
  @IsIn(NOTIFICATION_CATEGORIES)
  category!: NotificationCategory;

  @ApiProperty() @IsBoolean() email!: boolean;
  @ApiProperty() @IsBoolean() sms!: boolean;
  @ApiProperty() @IsBoolean() push!: boolean;
  @ApiProperty() @IsBoolean() inbox!: boolean;

  @ApiProperty({
    description:
      'Consent to marketing in this family. Defaults to false and has to be opted into; the four ' +
      'channel toggles default to true and are opted out of.',
  })
  @IsBoolean()
  marketingOptIn!: boolean;
}

export class NotificationPreferencesResponse {
  @ApiProperty({
    type: [NotificationPreferenceDto],
    description: 'One entry per trigger family, defaults filled in for anything never saved.',
  })
  preferences!: NotificationPreferenceDto[];
}

/*
 * ---------------------------------------------------------------------------
 * /admin/notifications/templates
 * ---------------------------------------------------------------------------
 */

export class TemplateAddressParamDto {
  @ApiProperty({ example: 'account.verification' })
  @IsString()
  @Validate(IsTemplateKeyConstraint)
  key!: string;

  @ApiProperty({ enum: NOTIFICATION_CHANNELS })
  @IsIn(NOTIFICATION_CHANNELS)
  channel!: NotificationChannel;

  @ApiProperty({ example: 'en' })
  @IsString()
  @Validate(IsLocaleConstraint)
  locale!: string;
}

export class TemplateKeyParamDto {
  @ApiProperty({ example: 'account.verification' })
  @IsString()
  @Validate(IsTemplateKeyConstraint)
  key!: string;
}

export class SetTemplateDto {
  @ApiPropertyOptional({ description: 'Empty for SMS, push and inbox.', default: '' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  subject?: string;

  @ApiProperty({
    description:
      'Handlebars source. For the email channel it may be MJML, which is detected by an `<mjml>` ' +
      'root and compiled after the values are substituted.',
  })
  @IsString()
  @MaxLength(64_000)
  body!: string;

  @ApiPropertyOptional({
    description:
      'A path, never a URL: the engine builds both `jeiger://` and `https://jeiger.app/…` from it.',
    nullable: true,
    example: '/events/{{eventId}}',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  deepLinkTpl?: string | null;

  @ApiProperty() @IsBoolean() enabled!: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'From-identity; null uses the default.' })
  @IsOptional()
  @IsString()
  @MaxLength(320)
  sender?: string | null;

  @ApiPropertyOptional({
    description: 'immediate | scheduled(delayMinutes) | batched(windowMinutes).',
    type: 'object',
    additionalProperties: true,
    example: { kind: 'immediate' },
  })
  @IsOptional()
  @Validate(IsDelayPolicyConstraint)
  delayPolicy?: DelayPolicy;

  @ApiPropertyOptional({
    description:
      'Narrows which of the recipients a trigger named receive this. AND across dimensions, OR ' +
      'within one; a recipient who cannot answer a stated dimension does not match.',
    type: 'object',
    additionalProperties: true,
    example: { countries: ['CA'] },
  })
  @IsOptional()
  @Validate(IsAudienceRuleConstraint)
  audienceRule?: AudienceRule;

  @ApiPropertyOptional({
    description: 'Per recipient. Null is uncapped.',
    type: 'object',
    nullable: true,
    additionalProperties: true,
    example: { max: 1, windowMinutes: 1440 },
  })
  @IsOptional()
  @Validate(IsFrequencyCapConstraint)
  frequencyCap?: FrequencyCap;

  @ApiPropertyOptional({
    description: 'Across all recipients. Null is unthrottled.',
    type: 'object',
    nullable: true,
    additionalProperties: true,
    example: { maxPerWindow: 1000, windowMinutes: 60 },
  })
  @IsOptional()
  @Validate(IsThrottleRuleConstraint)
  throttle?: ThrottleRule;
}

export class AdminTemplateResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: NOTIFICATION_CHANNELS }) channel!: NotificationChannel;
  @ApiProperty() locale!: string;
  @ApiProperty({ enum: NOTIFICATION_CATEGORIES }) category!: NotificationCategory;
  @ApiProperty({ description: 'From the catalogue, not the row.' }) description!: string;
  @ApiProperty({ description: 'Where the key comes from.' }) source!: string;
  @ApiProperty({
    description: 'Ignores the recipient’s category preference. Suppression still applies.',
  })
  transactional!: boolean;
  @ApiProperty({ description: 'Catalogued but not yet written; seeded empty and disabled.' })
  placeholder!: boolean;
  @ApiProperty({ type: [String], description: 'Variables a trigger must supply.' })
  variables!: string[];

  @ApiProperty() subject!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ nullable: true }) deepLinkTpl!: string | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ nullable: true }) sender!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true }) delayPolicy!: DelayPolicy;
  @ApiProperty({ type: 'object', additionalProperties: true }) audienceRule!: AudienceRule;
  @ApiProperty({ type: 'object', nullable: true, additionalProperties: true })
  frequencyCap!: FrequencyCap;
  @ApiProperty({ type: 'object', nullable: true, additionalProperties: true })
  throttle!: ThrottleRule;

  @ApiProperty({ description: 'Bumped on every admin write; 0 for a seeded row.' })
  version!: number;
  @ApiProperty({ description: 'False when the row has never been created.' }) stored!: boolean;
  @ApiProperty({ nullable: true, format: 'uuid' }) updatedBy!: string | null;
  @ApiProperty({ nullable: true }) updatedAt!: string | null;
}

/*
 * ---------------------------------------------------------------------------
 * Unsubscribe
 * ---------------------------------------------------------------------------
 */

export class UnsubscribeQueryDto {
  @ApiProperty({ description: 'The signed token from the link in the message.' })
  @IsString()
  @MaxLength(2_048)
  token!: string;
}

/**
 * The body of a one-click unsubscribe POST.
 *
 * Two fields and both optional, and the second is the interesting one. RFC 8058
 * says a mail client's one-click request posts the literal form body
 * `List-Unsubscribe=One-Click`; the global `ValidationPipe` runs with
 * `forbidNonWhitelisted`, so a DTO that did not declare it would answer 400 and
 * the unsubscribe would silently fail for every Gmail and Yahoo recipient. It is
 * declared, validated as a bounded string, and ignored — the token is what
 * identifies the address, and it arrives in the query string.
 */
export class UnsubscribeBodyDto {
  @ApiPropertyOptional({ description: 'The signed token, when the form posts it.' })
  @IsOptional()
  @IsString()
  @MaxLength(2_048)
  token?: string;

  @ApiPropertyOptional({
    description: 'RFC 8058 sends the literal value `One-Click`. Accepted and ignored.',
    example: 'One-Click',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  'List-Unsubscribe'?: string;
}

export class UnsubscribeResponse {
  @ApiProperty({ description: 'True once the address is suppressed on that channel.' })
  unsubscribed!: boolean;

  @ApiProperty({ enum: NOTIFICATION_CHANNELS })
  channel!: NotificationChannel;

  @ApiProperty({ description: 'Copy for the confirmation page.' })
  message!: string;
}
