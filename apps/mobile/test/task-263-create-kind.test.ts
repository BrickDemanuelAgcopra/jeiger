import { CREATE_KIND_LABELS, eventKindLabel } from '@/lib/create-kind';

/** TASK-263 (`EVT-24`, q1486): the phone names a party and a game, not "Meetup". */
describe('eventKindLabel', () => {
  it('names each of the four entries', () => {
    expect(eventKindLabel('meetup', null)).toBe('Meetup');
    expect(eventKindLabel('date', null)).toBe('Date Event');
    expect(eventKindLabel('meetup', 'party')).toBe('Party');
    expect(eventKindLabel('meetup', 'game')).toBe('Friendly game');
  });

  it('keeps the other kinds and an official event as they were', () => {
    expect(eventKindLabel('standard', null)).toBe('Event');
    expect(eventKindLabel('meetup', null, true)).toBe('Official event');
  });

  it('gives the four entries four words', () => {
    expect(new Set(Object.values(CREATE_KIND_LABELS)).size).toBe(4);
  });
});
