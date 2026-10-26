/**
 * Inviting a Meetup's guests by email (TASK-174 · `NOT-3`; PRD §12 q1277,
 * q1278).
 *
 * A host types people in, or brings a CSV or XLSX file. Either way the input
 * becomes **records** (rows of cells) and one function turns records into
 * guests and problems, so a typed line, a CSV row and a spreadsheet row are
 * judged by the same rules:
 *
 * - the columns are found by their header (`name`, `email`, `phone`, in any
 *   order, English or Spanish) when the first record has one, else by
 *   position, with a cell that looks like an address taken as the email;
 * - an email is required and must be one; a name is optional (the part of the
 *   address before `@` stands in); a phone, when given, must look like one but
 *   is **not kept** — there is no SMS to send it to yet (q1277);
 * - the same address twice in one file is one guest, the second line a
 *   `duplicate_in_file` problem.
 *
 * What this cannot know — who is already invited, how many places are left —
 * the API adds to the problems (`already_invited`, `over_limit`).
 */

import { z } from 'zod';

import { parseCsv } from './organizations.js';

/** What a host may be told about one line. */
export const GUEST_IMPORT_PROBLEM_CODES = [
  'missing_email',
  'invalid_email',
  'invalid_phone',
  'duplicate_in_file',
  'already_invited',
  'over_limit',
  'unreadable',
] as const;
export type GuestImportProblemCode = (typeof GUEST_IMPORT_PROBLEM_CODES)[number];

export const GuestImportProblemSchema = z
  .object({
    /** 1-based line (or spreadsheet row) the problem is on; 0 for the whole file. */
    line: z.int().min(0),
    code: z.enum(GUEST_IMPORT_PROBLEM_CODES),
    message: z.string(),
  })
  .strict();
export type GuestImportProblem = z.infer<typeof GuestImportProblemSchema>;

const GuestNameSchema = z.string().trim().min(1).max(80);
const GuestEmailSchema = z.email().max(254);

/** One person to invite. */
export const GuestInviteRowSchema = z
  .object({
    name: GuestNameSchema,
    email: GuestEmailSchema,
  })
  .strict();
export type GuestInviteRow = z.infer<typeof GuestInviteRowSchema>;

/** A preview: who would be invited, what was wrong, and the room left. */
export const GuestImportPreviewSchema = z
  .object({
    rows: z.array(GuestInviteRowSchema.extend({ line: z.int().min(1) }).strict()),
    problems: z.array(GuestImportProblemSchema),
    /** How many more guests this Meetup may invite by email. */
    remaining: z.int().min(0),
  })
  .strict();
export type GuestImportPreview = z.infer<typeof GuestImportPreviewSchema>;

/** The typed-in form of the preview's input. */
export const GuestImportTextSchema = z.object({ text: z.string().max(200_000) }).strict();

/** The send: the rows the host kept from the preview, checked again. */
export const MEETUP_INVITATIONS_MAX_ROWS = 1_000;
export const MeetupInvitationsWriteSchema = z
  .object({ rows: z.array(GuestInviteRowSchema).min(1).max(MEETUP_INVITATIONS_MAX_ROWS) })
  .strict();
export type MeetupInvitationsWrite = z.infer<typeof MeetupInvitationsWriteSchema>;

export const MeetupInvitationsResultSchema = z
  .object({
    /** Invitations enqueued. */
    sent: z.int().min(0),
    /** Guests created whose invitation could not be enqueued (SendError; resend later). */
    sendErrors: z.int().min(0),
    /** Rows refused on the second check. */
    problems: z.array(GuestImportProblemSchema),
  })
  .strict();
export type MeetupInvitationsResult = z.infer<typeof MeetupInvitationsResultSchema>;

/** A guest's invitation link, for "copy their link". */
export const MeetupInviteLinkSchema = z.object({ url: z.url() }).strict();
export type MeetupInviteLink = z.infer<typeof MeetupInviteLinkSchema>;

/* ------------------------------------------------------------- parsing */

const HEADERS: Readonly<Record<'name' | 'email' | 'phone', readonly string[]>> = {
  name: ['name', 'full name', 'nombre', 'guest', 'invitado'],
  email: ['email', 'e-mail', 'email address', 'correo', 'correo electrónico', 'mail'],
  phone: ['phone', 'mobile', 'phone number', 'teléfono', 'telefono', 'móvil', 'movil'],
};

const looksLikeEmail = (cell: string): boolean => cell.includes('@');
const PHONE_PATTERN = /^\+?[\d\s().-]{6,24}$/u;

function columnsOf(first: readonly string[]): {
  readonly name?: number;
  readonly email?: number;
  readonly phone?: number;
} | null {
  const found: { name?: number; email?: number; phone?: number } = {};
  first.forEach((cell, index) => {
    const label = cell.trim().toLowerCase();
    for (const key of ['name', 'email', 'phone'] as const) {
      if (found[key] === undefined && HEADERS[key].includes(label)) found[key] = index;
    }
  });
  return found.email === undefined ? null : found;
}

/**
 * Records → guests and problems. A record's line is its 1-based position (a
 * spreadsheet's header is row 1) unless `lines` says otherwise — typed text,
 * where one line may hold several addresses.
 */
export function guestsFromRecords(
  records: readonly (readonly string[])[],
  lines?: readonly number[],
): {
  readonly rows: (GuestInviteRow & { readonly line: number })[];
  readonly problems: GuestImportProblem[];
} {
  const rows: (GuestInviteRow & { line: number })[] = [];
  const problems: GuestImportProblem[] = [];
  const header = records.length > 0 ? columnsOf(records[0] ?? []) : null;
  const seen = new Set<string>();

  records.forEach((record, index) => {
    const line = lines?.[index] ?? index + 1;
    if (header !== null && index === 0) return;
    const cells = record.map((cell) => cell.trim());
    if (cells.every((cell) => cell === '')) return;

    let email: string | undefined;
    let name: string | undefined;
    let phone: string | undefined;
    if (header === null) {
      const at = cells.findIndex(looksLikeEmail);
      email = at === -1 ? undefined : cells[at];
      const others = cells.filter((_, cell) => cell !== at && cells[cell] !== '');
      name = others.find((cell) => !PHONE_PATTERN.test(cell));
      phone = others.find((cell) => PHONE_PATTERN.test(cell));
    } else {
      email = header.email === undefined ? undefined : cells[header.email];
      name = header.name === undefined ? undefined : cells[header.name];
      phone = header.phone === undefined ? undefined : cells[header.phone];
    }

    if (email === undefined || email === '') {
      problems.push({ line, code: 'missing_email', message: `Line ${line} has no email.` });
      return;
    }
    const parsed = GuestEmailSchema.safeParse(email.toLowerCase());
    if (!parsed.success) {
      problems.push({
        line,
        code: 'invalid_email',
        message: `Line ${line}: “${email.slice(0, 80)}” is not an email address.`,
      });
      return;
    }
    if (phone !== undefined && phone !== '' && !PHONE_PATTERN.test(phone)) {
      problems.push({
        line,
        code: 'invalid_phone',
        message: `Line ${line}: the phone number is not one; the guest is invited by email anyway.`,
      });
    }
    const address = parsed.data;
    if (seen.has(address)) {
      problems.push({
        line,
        code: 'duplicate_in_file',
        message: `Line ${line} repeats ${address}; they are invited once.`,
      });
      return;
    }
    seen.add(address);
    const given = GuestNameSchema.safeParse(name ?? '');
    rows.push({
      line,
      email: address,
      name: given.success ? given.data : (address.split('@')[0] ?? address).slice(0, 80),
    });
  });
  return { rows, problems };
}

/** `Ana López <ana@example.com>` → `['Ana López', 'ana@example.com']`. */
const ANGLE = /^\s*(.*?)\s*<\s*([^<>\s]+)\s*>\s*$/u;

/**
 * Typed lines: `Name <email>`, `email, name`, `name, email`, or a bare
 * address — one person per line, or several bare addresses separated by
 * commas or semicolons on one line.
 */
export function recordsFromText(text: string): {
  readonly records: string[][];
  readonly lines: number[];
} {
  const records: string[][] = [];
  const lines: number[] = [];
  text.split(/\r\n|\r|\n/u).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '') return;
    const angle = ANGLE.exec(line);
    if (angle !== null) {
      records.push([angle[1] ?? '', angle[2] ?? '']);
      lines.push(index + 1);
      return;
    }
    const cells = line.split(/[,;\t]/u).map((cell) => cell.trim());
    if (cells.length > 1 && cells.every((cell) => cell === '' || looksLikeEmail(cell))) {
      for (const cell of cells) {
        if (cell === '') continue;
        records.push([cell]);
        lines.push(index + 1);
      }
      return;
    }
    records.push(cells);
    lines.push(index + 1);
  });
  return { records, lines };
}

/** A CSV file's text → records, or the reason it could not be read. */
export function recordsFromCsv(
  text: string,
):
  | { readonly ok: true; readonly records: readonly (readonly string[])[] }
  | { readonly ok: false; readonly message: string } {
  return parseCsv(text);
}
