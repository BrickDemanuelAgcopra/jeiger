/**
 * `GET /events/form-rules` — the limits the event form states (P52 · `EVT-3`,
 * `EVT-5`, `EVT-6`, feature map §11 Super Admin column: "Character limits",
 * "max topics", "Theme rules, max products", "Max participants").
 *
 * ## Why a read of its own
 *
 * The form has to say "up to 5 topics" and stop offering "+" at the Theme cap,
 * and no response carried those numbers: they are `config` rows the service
 * applies on every write. A client restating PDD §21's defaults would be right
 * until an administrator changed one, and wrong from then on without a
 * failing test anywhere. So the owner of the rules answers them (the
 * pattern CLAUDE.md records for P51: a UI read the API cannot answer is a
 * narrow read on the owning module).
 *
 * ## Global scope, as the writes that count against them read it
 *
 * `event.max_participants` and `taxonomy.max_topics_per_event` are resolved at
 * the global scope by their services today, and the form opens before an event
 * has a location. The two text limits and the Theme cap are also re-checked
 * against the event's own location on save, so a region that tightened one is
 * still enforced, and the refusal names it.
 *
 * Authenticated and ungated: reading the rules exercises nothing a plan sells,
 * and every route it helps a form reach carries its own `@Requires`.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { EventFormRules } from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { EventFormRulesResponse } from './dto/event-response.dto.js';

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/form-rules', version: '1' })
export class EventFormRulesController {
  constructor(private readonly config: ConfigStore) {}

  @Get()
  @ApiOperation({
    summary: 'The limits the event form states: themes, topics, participants, text.',
  })
  @ApiOkResponse({ type: EventFormRulesResponse })
  async read(): Promise<EventFormRulesResponse> {
    return formRules(this.config);
  }
}

export async function formRules(config: Pick<ConfigStore, 'get'>): Promise<EventFormRules> {
  const [
    maxThemeProducts,
    maxTopics,
    maxParticipants,
    titleMaxLength,
    descriptionMaxLength,
    minThemeProducts,
  ] = await Promise.all([
    config.get('event.max_theme_products', {}),
    config.get('taxonomy.max_topics_per_event', {}),
    config.get('event.max_participants', {}),
    config.get('event.title_max_length', {}),
    config.get('event.description_max_length', {}),
    config.get('event.min_theme_products', {}),
  ]);
  return {
    maxThemeProducts,
    minThemeProducts,
    maxTopics,
    maxParticipants,
    titleMaxLength,
    descriptionMaxLength,
  };
}
