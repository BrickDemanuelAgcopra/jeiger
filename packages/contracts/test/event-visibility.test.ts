import { describe, expect, it } from 'vitest';

import {
  DEFAULT_VISIBILITY,
  EventVisibilityWriteSchema,
  listedVisibility,
} from '../src/event-visibility.js';

/** TASK-258b (`EVT-24`, q1486): public, unlisted, private. */
describe('event visibility', () => {
  it('lists only a public event, and an event with no row', () => {
    expect(listedVisibility('public')).toBe(true);
    expect(listedVisibility(null)).toBe(true);
    expect(listedVisibility(undefined)).toBe(true);
    expect(listedVisibility('unlisted')).toBe(false);
    expect(listedVisibility('private')).toBe(false);
  });

  it('starts a party and a date private, a Meetup and a game public', () => {
    expect(DEFAULT_VISIBILITY).toEqual({
      meetup: 'public',
      game: 'public',
      party: 'private',
      date: 'private',
    });
  });

  it('accepts the three and nothing else', () => {
    expect(EventVisibilityWriteSchema.safeParse({ visibility: 'unlisted' }).success).toBe(true);
    expect(EventVisibilityWriteSchema.safeParse({ visibility: 'secret' }).success).toBe(false);
    expect(EventVisibilityWriteSchema.safeParse({ visibility: 'public', extra: 1 }).success).toBe(
      false,
    );
  });
});
