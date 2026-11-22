/**
 * `GET /events/form-rules` (P52): the limits the event form states, each
 * read from its own `config` key — never a constant — at the global scope.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventFormRulesController } from '../../../src/modules/event/form-rules.controller.js';

describe('event form rules', () => {
  it('answers each limit from its config key', async () => {
    const values: Record<string, number> = {
      'event.max_theme_products': 4,
      'taxonomy.max_topics_per_event': 5,
      'event.max_participants': 12,
      'event.title_max_length': 90,
      'event.description_max_length': 3000,
      'event.min_theme_products': 1,
    };
    const get = vi.fn(async (key: string, _context: object) => values[key]);
    const controller = new EventFormRulesController({ get } as never);

    await expect(controller.read()).resolves.toEqual({
      maxThemeProducts: 4,
      minThemeProducts: 1,
      maxTopics: 5,
      maxParticipants: 12,
      titleMaxLength: 90,
      descriptionMaxLength: 3000,
    });
    expect(get.mock.calls.map(([key, context]) => [key, context])).toEqual(
      Object.keys(values).map((key) => [key, {}]),
    );
  });

  it('reflects an administrator’s change on the next read', async () => {
    let max = 50;
    const controller = new EventFormRulesController({
      get: vi.fn(async (key: string) => (key === 'event.max_participants' ? max : 1)),
    } as never);
    expect((await controller.read()).maxParticipants).toBe(50);
    max = 8;
    expect((await controller.read()).maxParticipants).toBe(8);
  });
});
