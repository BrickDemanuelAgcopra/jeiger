/**
 * A repeating event's new occurrence opens for RSVPs as the occurrence it was
 * copied from did (`RSVP-1` with `EVT-8`; PRD §12 q281): capacity, guests and
 * questions carried over, the window moved by exactly the distance the start
 * moved, and nothing overwritten or invented.
 */

import { describe, expect, it, vi } from 'vitest';

import { RsvpSeriesSettingsListener } from '../../../src/modules/rsvp/settings/series-settings.listener.js';

const SOURCE = 'e4e4e4e4-0000-4000-8000-000000000001';
const TARGET = 'e4e4e4e4-0000-4000-8000-000000000002';
const WEEK = 7 * 86_400_000;
const SOURCE_START = new Date('2030-03-05T18:00:00.000Z');

function build(
  options: { targetSettings?: boolean; sourceSettings?: boolean; targetStart?: Date | null } = {},
) {
  const facts = new Map([
    [SOURCE, { eventId: SOURCE, startsAt: SOURCE_START }],
    [
      TARGET,
      {
        eventId: TARGET,
        startsAt:
          options.targetStart === undefined
            ? new Date(SOURCE_START.getTime() + WEEK)
            : options.targetStart,
      },
    ],
  ]);
  const events = { factsFor: vi.fn(async (eventId: string) => facts.get(eventId)) };
  const settings = new Map<string, Record<string, unknown>>();
  if (options.sourceSettings !== false) {
    settings.set(SOURCE, {
      eventId: SOURCE,
      capacity: 30,
      opensAt: new Date(SOURCE_START.getTime() - 5 * 86_400_000),
      closesAt: new Date(SOURCE_START.getTime() - 3_600_000),
      maxGuests: 2,
      questions: [{ id: 'diet', type: 'short_text', label: 'Diet?', required: false }],
      updatedBy: 'organizer',
    });
  }
  if (options.targetSettings === true) settings.set(TARGET, { eventId: TARGET, capacity: 5 });
  const store = {
    settingsFor: vi.fn(async (eventId: string) => settings.get(eventId)),
    saveSettings: vi.fn(async (write: Record<string, unknown>) => {
      settings.set(write['eventId'] as string, write);
      return write;
    }),
  };
  const dataSource = { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) };
  return {
    listener: new RsvpSeriesSettingsListener(dataSource as never, events as never, store as never),
    settings,
    store,
  };
}

const published = (payload: Record<string, unknown>) =>
  ({
    id: 'env',
    name: 'event.published',
    subject: { type: 'event', id: TARGET },
    payload,
  }) as never;

describe('RsvpSeriesSettingsListener (q281)', () => {
  it('copies the settings with the window moved by the start’s distance, and no author', async () => {
    const { listener, settings } = build();
    await listener.onPublished(published({ eventId: TARGET, copiedFromEventId: SOURCE }));
    expect(settings.get(TARGET)).toEqual({
      eventId: TARGET,
      capacity: 30,
      opensAt: new Date(SOURCE_START.getTime() - 5 * 86_400_000 + WEEK),
      closesAt: new Date(SOURCE_START.getTime() - 3_600_000 + WEEK),
      maxGuests: 2,
      questions: [{ id: 'diet', type: 'short_text', label: 'Diet?', required: false }],
      updatedBy: null,
    });
  });

  it('ignores an ordinary publish, and never overwrites or invents settings', async () => {
    const ordinary = build();
    await ordinary.listener.onPublished(published({ eventId: TARGET }));
    expect(ordinary.store.saveSettings).not.toHaveBeenCalled();

    const existing = build({ targetSettings: true });
    expect(await existing.listener.copy(SOURCE, TARGET)).toBe(false);
    expect(existing.settings.get(TARGET)).toEqual({ eventId: TARGET, capacity: 5 });

    expect(await build({ sourceSettings: false }).listener.copy(SOURCE, TARGET)).toBe(false);
    expect(await build({ targetStart: null }).listener.copy(SOURCE, TARGET)).toBe(false);
  });

  it('never throws', async () => {
    const { listener, store } = build();
    store.settingsFor.mockRejectedValueOnce(new Error('down'));
    await expect(
      listener.onPublished(published({ copiedFromEventId: SOURCE })),
    ).resolves.toBeUndefined();
  });
});
