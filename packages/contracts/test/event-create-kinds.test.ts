import { describe, expect, it } from 'vitest';

import { CREATE_KIND_ICONS, CREATE_KINDS, createKindOf } from '../src/event-create-kinds.js';

/** TASK-263 (`EVT-24`, q1486): the four Create Event entries, named from the event. */
describe('createKindOf', () => {
  it('names a Date, a plain Meetup, a party and a game', () => {
    expect(createKindOf('date', null)).toBe('date');
    expect(createKindOf('meetup', null)).toBe('meetup');
    expect(createKindOf('meetup', undefined)).toBe('meetup');
    expect(createKindOf('meetup', 'party')).toBe('party');
    expect(createKindOf('meetup', 'game')).toBe('game');
  });

  it('leaves every other kind to its own label', () => {
    for (const type of ['standard', 'network', 'fundraising', 'community', 'elite_only']) {
      expect(createKindOf(type, null)).toBeNull();
    }
  });

  it('gives each of the four its own icon', () => {
    const icons = CREATE_KINDS.map((kind) => CREATE_KIND_ICONS[kind]);
    expect(new Set(icons).size).toBe(CREATE_KINDS.length);
  });
});
