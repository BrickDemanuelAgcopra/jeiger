/**
 * A host's guest-list file → records (TASK-174 · `NOT-3`; PRD §12 q1278;
 * CLAUDE.md "validate magic bytes, never extension or MIME header").
 *
 * - **What it is** comes from its first bytes: `PK\x03\x04` is a ZIP, read as
 *   an XLSX; anything else must be UTF-8 text with no NUL, read as CSV. The
 *   name and the declared type are not consulted.
 * - **An XLSX is opened only after its size is known.** Its central directory
 *   states every entry's uncompressed size; the file is refused when the sum
 *   is over `maxUnpacked`, when an entry is ZIP64 (sizes this small never
 *   need it), or when the directory cannot be read — before any byte is
 *   inflated. A zip bomb is a few kilobytes that claim a few gigabytes.
 * - The first sheet is read (`read-excel-file`): a cell's stored value, never
 *   a formula evaluated. Dates and numbers become their text.
 *
 * Nothing is written anywhere: the buffer is the request's, and it goes when
 * the request does.
 */

import { readSheet } from 'read-excel-file/node';
import { recordsFromCsv } from '@jeiger/contracts';

export type GuestFileRead =
  | {
      readonly ok: true;
      readonly kind: 'csv' | 'xlsx';
      readonly records: readonly (readonly string[])[];
    }
  | { readonly ok: false; readonly message: string };

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
const ZIP_END_MIN = 22;
const ZIP_COMMENT_MAX = 65_535;
const ZIP64_MARK = 0xffffffff;

/**
 * The sum of a ZIP's uncompressed entry sizes, from its central directory;
 * `null` when the directory cannot be read or an entry is ZIP64.
 */
export function zipUnpackedSize(buffer: Buffer): number | null {
  if (buffer.length < ZIP_END_MIN) return null;
  const earliest = Math.max(0, buffer.length - ZIP_END_MIN - ZIP_COMMENT_MAX);
  let end = -1;
  for (let at = buffer.length - ZIP_END_MIN; at >= earliest; at -= 1) {
    if (buffer.readUInt32LE(at) === ZIP_END) {
      end = at;
      break;
    }
  }
  if (end === -1) return null;
  const entries = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryAt = buffer.readUInt32LE(end + 16);
  if (directoryAt === ZIP64_MARK || directoryAt + directorySize > end) return null;

  let total = 0;
  let at = directoryAt;
  for (let entry = 0; entry < entries; entry += 1) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== ZIP_CENTRAL) return null;
    const unpacked = buffer.readUInt32LE(at + 24);
    const packed = buffer.readUInt32LE(at + 20);
    if (unpacked === ZIP64_MARK || packed === ZIP64_MARK) return null;
    total += unpacked;
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return total;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

export async function readGuestFile(buffer: Buffer, maxUnpacked: number): Promise<GuestFileRead> {
  if (buffer.length === 0) return { ok: false, message: 'The file is empty.' };

  if (buffer.length >= 4 && buffer.readUInt32LE(0) === ZIP_LOCAL) {
    const unpacked = zipUnpackedSize(buffer);
    if (unpacked === null) {
      return {
        ok: false,
        message: 'That spreadsheet could not be read. Save it as .xlsx or .csv.',
      };
    }
    if (unpacked > maxUnpacked) {
      return {
        ok: false,
        message:
          'That spreadsheet is too large once opened. Keep it to one sheet of names and emails.',
      };
    }
    try {
      const rows = await readSheet(buffer);
      return { ok: true, kind: 'xlsx', records: rows.map((row) => row.map(cellText)) };
    } catch {
      return {
        ok: false,
        message: 'That spreadsheet could not be read. Save it as .xlsx or .csv.',
      };
    }
  }

  if (buffer.includes(0)) {
    return { ok: false, message: 'Send a CSV or an XLSX file.' };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return { ok: false, message: 'Save the CSV as UTF-8 and try again.' };
  }
  const parsed = recordsFromCsv(text);
  return parsed.ok
    ? { ok: true, kind: 'csv', records: parsed.records }
    : { ok: false, message: `That CSV could not be read: ${parsed.message}` };
}
