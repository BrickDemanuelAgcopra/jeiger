/**
 * The guest import's file reader (TASK-174 · `NOT-3`; PRD §12 q1278): magic
 * bytes decide CSV or XLSX, an XLSX's unpacked size is read from its central
 * directory before anything is inflated, and a formula is its stored value.
 */

import { guestsFromRecords } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  readGuestFile,
  zipUnpackedSize,
} from '../../../src/modules/rsvp/meetup/guest-import-file.js';
import { xlsxOf, zipOf } from '../../support/zip-writer.js';

const LIMIT = 4 * 1024 * 1024;

describe('readGuestFile', () => {
  it('reads an XLSX’s first sheet, a formula as its stored value', async () => {
    const file = xlsxOf([
      ['Name', 'Email', 'Phone'],
      ['Ana López', 'ana@example.com', '+1 416 555 0100'],
      ['Ben', '=LOWER("BEN@EXAMPLE.COM")|ben@example.com', ''],
    ]);
    const read = await readGuestFile(file, LIMIT);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.kind).toBe('xlsx');
    expect(guestsFromRecords(read.records).rows).toEqual([
      { line: 2, name: 'Ana López', email: 'ana@example.com' },
      { line: 3, name: 'Ben', email: 'ben@example.com' },
    ]);
  });

  it('reads a CSV whatever its name or declared type would have said', async () => {
    const read = await readGuestFile(Buffer.from('email,name\nana@example.com,Ana\n'), LIMIT);
    expect(read).toMatchObject({ ok: true, kind: 'csv' });
  });

  it('refuses a zip bomb from its central directory, before inflating anything', async () => {
    const bomb = zipOf([
      { name: 'xl/worksheets/sheet1.xml', data: 'tiny', claimedSize: LIMIT + 1 },
    ]);
    expect(zipUnpackedSize(bomb)).toBe(LIMIT + 1);
    const read = await readGuestFile(bomb, LIMIT);
    expect(read).toEqual({ ok: false, message: expect.stringContaining('too large') });
  });

  it('refuses a ZIP64 entry, a broken directory, a binary, and text that is not UTF-8', async () => {
    const zip64 = zipOf([{ name: 'a.xml', data: 'x', claimedSize: 0xffffffff }]);
    expect(zipUnpackedSize(zip64)).toBeNull();
    expect((await readGuestFile(zip64, LIMIT)).ok).toBe(false);

    const truncated = xlsxOf([['email'], ['ana@example.com']]).subarray(0, 200);
    expect((await readGuestFile(truncated, LIMIT)).ok).toBe(false);

    expect((await readGuestFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]), LIMIT)).ok).toBe(
      false,
    );
    expect((await readGuestFile(Buffer.from([0x61, 0xff, 0xfe, 0x62]), LIMIT)).ok).toBe(false);
    expect((await readGuestFile(Buffer.alloc(0), LIMIT)).ok).toBe(false);
  });

  it('sums every entry the directory lists', () => {
    const zip = zipOf([
      { name: 'a', data: 'x'.repeat(100) },
      { name: 'b', data: 'y'.repeat(250) },
    ]);
    expect(zipUnpackedSize(zip)).toBe(350);
  });
});
