/**
 * `/api/v1/admin/notifications/templates` — the Super Admin's template manager
 * (`NOT-1`, feature map §32).
 *
 * The same CRUD shape as `/admin/config` and `/admin/flags`, for the same
 * reason: the **catalogue is code** (`NOTIFICATION_TEMPLATES` in
 * `@jeiger/contracts`), so an administrator never creates or destroys a
 * template — they write its copy, its channels' rows and its delivery rules.
 * `PUT` is an upsert keyed by `(key, channel, locale)`, which is how a
 * translation is added: a new locale is a new row, not a new template. A key
 * that is not catalogued is a 400, because a template no code fires is a manager
 * entry that looks like it is doing something and is not.
 *
 * **Versioned and audited**, as the P09 prompt asks. Every write bumps `version`
 * and writes `admin_audit` in the same transaction as the change
 * (`TemplateStore` → `AuditService.record`), which is what `CFG-2` and PRD §8
 * Auditability require. The audit row's `before`/`after` *is* the version
 * history — an immutable log an auditor already reads — and `version` is the
 * cheap identity of the current body that the renderer's cache and the delivery
 * log are keyed by.
 *
 * **No `@Requires()` here.** PDD §6's `can()` pipeline gates *user*
 * entitlements and arrives with its decorator in P14; admin routes are gated by
 * internal RBAC — `@AdminOnly()` plus
 * `@RequiresPermission('permission.notification.read'|'…edit')` as of P13.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  DEFAULT_AUDIENCE_RULE,
  DEFAULT_DELAY_POLICY,
  NOTIFICATION_TEMPLATES,
  notificationTemplate,
  type NotificationTemplateDefinition,
} from '@jeiger/contracts';
import { isEmail } from 'class-validator';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  AdminTemplateResponse,
  SetTemplateDto,
  TemplateAddressParamDto,
  TemplateKeyParamDto,
} from './dto/notifications.dto.js';
import { TemplateStore } from './template-store.service.js';
import type { TemplateRow } from './notification.types.js';

@ApiTags('admin/notifications')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/notifications/templates', version: '1' })
export class AdminNotificationTemplatesController {
  constructor(private readonly templates: TemplateStore) {}

  @Get()
  @RequiresPermission('permission.notification.read')
  @ApiOperation({
    summary: 'Every template row, joined to its catalogue entry.',
    description:
      'Catalogue-driven, not table-driven: a template added by a deploy but not yet seeded still ' +
      'appears, at its default, instead of being invisible until someone notices.',
  })
  @ApiOkResponse({ type: [AdminTemplateResponse] })
  async list(): Promise<AdminTemplateResponse[]> {
    const rows = await this.templates.allRows();
    const byKeyChannel = new Map<string, TemplateRow[]>();
    for (const row of rows) {
      const bucket = byKeyChannel.get(keyChannelOf(row));
      if (bucket === undefined) byKeyChannel.set(keyChannelOf(row), [row]);
      else bucket.push(row);
    }

    // One entry per *stored* row, so every locale of a translated template is
    // listed — and one placeholder entry per catalogued (key, channel) that has
    // no row at all, so a template a deploy added but a seed has not reached is
    // visible rather than absent.
    return NOTIFICATION_TEMPLATES.flatMap((definition) =>
      definition.channels.flatMap((channel) => {
        const stored = byKeyChannel.get(`${definition.key}:${channel}`) ?? [];
        return stored.length === 0
          ? [toResponse(definition, channel, undefined)]
          : stored.map((row) => toResponse(definition, channel, row));
      }),
    );
  }

  @Get(':key')
  @RequiresPermission('permission.notification.read')
  @ApiOperation({ summary: 'Every stored row for one template, across channels and locales.' })
  @ApiOkResponse({ type: [AdminTemplateResponse] })
  async findOne(@Param() params: TemplateKeyParamDto): Promise<AdminTemplateResponse[]> {
    const definition = notificationTemplate(params.key);
    // Unreachable while `IsTemplateKeyConstraint` guards the parameter; kept so
    // the 404 exists if the catalogue and the validator ever disagree.
    /* c8 ignore next */
    if (definition === undefined) throw new NotFoundException('Unknown notification template.');

    const rows = await this.templates.rowsFor(params.key);
    return rows.map((row) => toResponse(definition, row.channel, row));
  }

  @Put(':key/:channel/:locale')
  @RequiresPermission('permission.notification.edit')
  @ApiOperation({
    summary: 'Write one template row.',
    description:
      'Upsert keyed by (key, channel, locale). Adding a translation is adding a row. Bumps ' +
      '`version` and writes admin_audit in the same transaction.',
  })
  @ApiOkResponse({ type: AdminTemplateResponse })
  async set(
    @CurrentUser() principal: Principal,
    @Param() params: TemplateAddressParamDto,
    @Body() body: SetTemplateDto,
  ): Promise<AdminTemplateResponse> {
    const definition = notificationTemplate(params.key);
    /* c8 ignore next */
    if (definition === undefined) throw new NotFoundException('Unknown notification template.');

    /*
     * An email's sender is an address and nothing else (contracts, `sender`).
     * Nodemailer 11 refuses anything more, `JEIGER <no-reply@…>` included, so
     * one saved here would fail every email of the template (TASK-299).
     */
    if (params.channel === 'email' && body.sender != null && !isEmail(body.sender)) {
      const message = 'Give the sender as an email address only, without a name.';
      throw new BadRequestException({
        message,
        fieldErrors: [{ path: 'sender', code: 'invalid', message }],
      });
    }

    await this.templates.set(
      params,
      {
        subject: body.subject ?? '',
        body: body.body,
        deepLinkTpl: body.deepLinkTpl ?? null,
        enabled: body.enabled,
        sender: body.sender ?? null,
        delayPolicy: body.delayPolicy ?? DEFAULT_DELAY_POLICY,
        audienceRule: body.audienceRule ?? DEFAULT_AUDIENCE_RULE,
        frequencyCap: body.frequencyCap ?? null,
        throttle: body.throttle ?? null,
      },
      principal.id,
    );

    const stored = await this.templates.rowFor(params.key, params.channel, params.locale);
    return toResponse(definition, params.channel, stored);
  }

  @Delete(':key/:channel/:locale')
  @RequiresPermission('permission.notification.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove one template row.',
    description:
      'The template stays catalogued — the key is code — so this means "this channel and locale ' +
      'have no copy". The next send falls back down the locale ladder, or logs `no_template`.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: TemplateAddressParamDto,
  ): Promise<void> {
    const removed = await this.templates.remove(params, principal.id);
    if (!removed) throw new NotFoundException('That template has no stored row.');
  }
}

function keyChannelOf(row: TemplateRow): string {
  return `${row.key}:${row.channel}`;
}

function toResponse(
  definition: NotificationTemplateDefinition,
  channel: TemplateRow['channel'],
  row: TemplateRow | undefined,
): AdminTemplateResponse {
  return {
    key: definition.key,
    channel,
    locale: row?.locale ?? '',
    category: definition.category,
    description: definition.description,
    source: definition.source,
    transactional: definition.transactional,
    placeholder: definition.placeholder,
    variables: [...definition.variables],

    subject: row?.subject ?? '',
    body: row?.body ?? '',
    deepLinkTpl: row?.deepLinkTpl ?? null,
    enabled: row?.enabled ?? false,
    sender: row?.sender ?? null,
    delayPolicy: row?.delayPolicy ?? DEFAULT_DELAY_POLICY,
    audienceRule: row?.audienceRule ?? DEFAULT_AUDIENCE_RULE,
    frequencyCap: row?.frequencyCap ?? null,
    throttle: row?.throttle ?? null,

    version: row?.version ?? 0,
    stored: row !== undefined,
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}
