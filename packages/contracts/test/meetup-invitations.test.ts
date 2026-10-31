/**
 * The guest import's parser (TASK-174 · `NOT-3`; PRD §12 q1278): typed lines,
 * CSV and spreadsheet records judged by one set of rules.
 */

import { describe, expect, it } from 'vitest';

import {
  guestsFromRecords,
  MeetupGuestRowSchema,
  MeetupRsvpOptionsSchema,
  recordsFromCsv,
  recordsFromText,
} from '../src/index.js';

describe('typed lines', () => {
  it('reads Name <email>, “email, name”, “name, email” and several bare addresses on a line', () => {
    const { records, lines } = recordsFromText(
      [
        'Ana López <Ana@Example.com>',
        '',
        'ben@example.com, Ben Okafor',
        'Cara Diaz, cara@example.com',
        'dee@example.com; eli@example.com',
      ].join('\n'),
    );
    const { rows, problems } = guestsFromRecords(records, lines);
    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { line: 1, name: 'Ana López', email: 'ana@example.com' },
      { line: 3, name: 'Ben Okafor', email: 'ben@example.com' },
      { line: 4, name: 'Cara Diaz', email: 'cara@example.com' },
      { line: 5, name: 'dee', email: 'dee@example.com' },
      { line: 5, name: 'eli', email: 'eli@example.com' },
    ]);
  });

  it('names each problem by its own line, and invites a repeated address once', () => {
    const { records, lines } = recordsFromText(
      [
        'Ana',
        'not-an-address@',
        'ana@example.com',
        'ANA@example.com',
        'Ben, ben@example.com, 12',
      ].join('\n'),
    );
    const { rows, problems } = guestsFromRecords(records, lines);
    expect(rows.map((row) => row.email)).toEqual(['ana@example.com', 'ben@example.com']);
    expect(problems.map((problem) => [problem.line, problem.code])).toEqual([
      [1, 'missing_email'],
      [2, 'invalid_email'],
      [4, 'duplicate_in_file'],
    ]);
  });
});

describe('CSV', () => {
  it('finds the columns by their header in any order, in Spanish too, and keeps no phone', () => {
    const parsed = recordsFromCsv(
      '﻿Teléfono,Correo,Nombre\r\n+1 416 555 0100,ana@example.com,"López, Ana"\r\n,ben@example.com,\r\n',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { rows, problems } = guestsFromRecords(parsed.records);
    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { line: 2, name: 'López, Ana', email: 'ana@example.com' },
      { line: 3, name: 'ben', email: 'ben@example.com' },
    ]);
    expect(Object.keys(rows[0] ?? {})).not.toContain('phone');
  });

  it('flags a phone that is not one, and still invites by email', () => {
    const parsed = recordsFromCsv('name,email,phone\nAna,ana@example.com,call me\n');
    if (!parsed.ok) throw new Error(parsed.message);
    const { rows, problems } = guestsFromRecords(parsed.records);
    expect(rows).toHaveLength(1);
    expect(problems).toEqual([expect.objectContaining({ line: 2, code: 'invalid_phone' })]);
  });

  it('refuses a file it cannot read rather than guessing', () => {
    expect(recordsFromCsv('name,email\n"Ana,ana@example.com\n').ok).toBe(false);
  });

  it('reads a headerless file by position', () => {
    const parsed = recordsFromCsv('Ana,ana@example.com\nben@example.com\n');
    if (!parsed.ok) throw new Error(parsed.message);
    expect(guestsFromRecords(parsed.records).rows.map((row) => row.name)).toEqual(['Ana', 'ben']);
  });
});

describe('the shapes the API answers', () => {
  it('shows an unsubscribed guest and the time their invitation went out', () => {
    expect(
      MeetupGuestRowSchema.parse({
        id: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
        source: 'email',
        name: 'Ana',
        status: 'unsubscribed',
        plusOnes: 0,
        plusOneNames: [],
        answers: [],
        firstRsvpAt: null,
        waitlistPosition: null,
        lastSentAt: '2026-10-24T10:00:00.000Z',
        checkedInAt: null,
      }).status,
    ).toBe('unsubscribed');
  });

  it('carries the reminders switch with the other options', () => {
    expect(() =>
      MeetupRsvpOptionsSchema.parse({
        allowMaybe: true,
        approvalRequired: false,
        plusOneNamesRequired: false,
        shareLinkRsvp: true,
        hideGuestList: false,
        hideGuestCount: false,
      }),
    ).toThrow();
  });
});
