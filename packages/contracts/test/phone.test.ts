/**
 * `@jeiger/contracts/phone` and the participant row's sentences (TASK-228).
 *
 * The phone app sent a participant's number exactly as typed, and the API's
 * E.164 rule refused `415 555 0123` with "That participant is not well
 * formed." Both surfaces now read a typed number here, so the cases below are
 * what each sends, held to `EventParticipantWriteSchema` itself.
 */

import { describe, expect, it } from 'vitest';

import {
  EventParticipantWriteSchema,
  PARTICIPANT_FIELD_MESSAGES,
  participantFieldErrors,
} from '../src/index.js';
import { phoneCountryChoices, phoneCountryOf, typedPhoneOf } from '../src/phone.js';

describe('typedPhoneOf', () => {
  it('reads a number dialled at home for the chosen country, into E.164', () => {
    expect(typedPhoneOf('415 555 0123', 'US')).toBe('+14155550123');
    expect(typedPhoneOf('(415) 555-0123', 'US')).toBe('+14155550123');
    expect(typedPhoneOf('0917 123 4567', 'PH')).toBe('+639171234567');
  });

  it('reads a number typed with + as written, whatever the picker says', () => {
    expect(typedPhoneOf('+44 20 7946 0958', 'US')).toBe('+442079460958');
    expect(typedPhoneOf('+1 (415) 555-0123', undefined)).toBe('+14155550123');
  });

  it('keeps a number not valid for the country as typed, so the schema refuses it', () => {
    const typed = typedPhoneOf('555', 'US');
    expect(typed).toBe('555');
    expect(EventParticipantWriteSchema.safeParse({ name: 'Ann', phone: typed }).success).toBe(
      false,
    );
  });

  it('sends nothing for an empty box', () => {
    expect(typedPhoneOf(undefined, 'US')).toBeUndefined();
    expect(typedPhoneOf('  - ', 'US')).toBeUndefined();
  });

  it('never guesses a country that was not picked', () => {
    expect(typedPhoneOf('4155550123', undefined)).toBe('4155550123');
    expect(typedPhoneOf('4155550123', 'ZZ')).toBe('4155550123');
  });

  it('gives the schema a number it accepts for every read it converts', () => {
    for (const [typed, country] of [
      ['415 555 0123', 'US'],
      ['0917 123 4567', 'PH'],
      ['020 7946 0958', 'GB'],
    ] as const) {
      const phone = typedPhoneOf(typed, country);
      expect(EventParticipantWriteSchema.safeParse({ name: 'Ann', phone }).success).toBe(true);
    }
  });
});

describe('phoneCountryOf and phoneCountryChoices', () => {
  it('admits a known alpha-2 code in any case and nothing else', () => {
    expect(phoneCountryOf(' us ')).toBe('US');
    expect(phoneCountryOf('ZZ')).toBeUndefined();
    expect(phoneCountryOf('USA')).toBeUndefined();
    expect(phoneCountryOf(null)).toBeUndefined();
  });

  it('lists every country with its calling code', () => {
    const choices = phoneCountryChoices();
    expect(choices.length).toBeGreaterThan(200);
    expect(choices).toContainEqual({ country: 'US', callingCode: '1' });
    expect(choices).toContainEqual({ country: 'PH', callingCode: '63' });
  });
});

describe('participantFieldErrors', () => {
  it('says the contact rule beside both boxes, and one sentence per box', () => {
    const neither = EventParticipantWriteSchema.safeParse({ name: 'Ann' });
    expect(neither.success).toBe(false);
    if (neither.success) return;
    expect(participantFieldErrors(neither.error)).toEqual([
      { path: 'email', code: 'custom', message: PARTICIPANT_FIELD_MESSAGES.contact },
      { path: 'phone', code: 'custom', message: PARTICIPANT_FIELD_MESSAGES.contact },
    ]);
  });

  it('words a bad number and a bad address in the row’s own sentences', () => {
    const bad = EventParticipantWriteSchema.safeParse({
      name: 'Ann',
      email: 'not-an-address',
      phone: '555',
    });
    expect(bad.success).toBe(false);
    if (bad.success) return;
    expect(participantFieldErrors(bad.error)).toEqual([
      { path: 'email', code: 'invalid_format', message: PARTICIPANT_FIELD_MESSAGES.email },
      { path: 'phone', code: 'invalid_format', message: PARTICIPANT_FIELD_MESSAGES.phone },
    ]);
  });
});
