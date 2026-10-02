/**
 * Enterprise organizations — `ADS-3` (P101a · TASK-101a; feature map §27 row 1; ADR-141).
 *
 * > `| Organization / brand account, multiple businesses, location grouping,
 * > bulk updates (profile, hours, photos, CTAs, highlights), brand & location
 * > ads, user/location permissions, multi-location analytics & surveys, lead
 * > routing, CRM/API, data feeds | — | Central dashboard | Parent-child
 * > hierarchy, import engine, aggregation, routing engine, feed manager | Y |`
 *
 * What this file carries, and where the rest of the row went:
 *
 * | §27 says                         | here |
 * |----------------------------------|------|
 * | organization / brand account     | {@link OrganizationSchema}; `POST /organizations`, `@Requires('enterprise.organizations')` (flag `enterprise_organizations`, seeded off) |
 * | multiple businesses              | an organization's **locations** — a business is in **one** organization at a time (q957) |
 * | location grouping                | {@link OrganizationLocationGroupSchema} |
 * | user/location permissions        | §38's business ladder granted **at the organization** (every location) or **at a location group** (its locations), module narrowing included (ADR-141 §1) |
 * | bulk updates                     | the import engine: {@link parseOrganizationImport} over {@link ORGANIZATION_IMPORT_COLUMNS}; photos excluded (q960) |
 * | Parent-child hierarchy           | `/admin/organizations` — suspend and reinstate |
 * | brand & location ads             | TASK-101c |
 * | multi-location analytics & surveys, lead routing, CRM/API, data feeds | TASK-101b |
 */

import { z } from 'zod';

import {
  findOverlappingIntervals,
  CalendarDateSchema,
  WeeklyHoursSchema,
} from './business-hours.js';
import type { HoursInterval, WeeklyHours } from './business-hours.js';
import type { BusinessAction } from './business-actions.js';
import { BusinessActionSchema, CUSTOM_CTA_ACTIONS } from './business-page.js';
import { PhoneNumberSchema } from './identity.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { BusinessModuleSchema } from './rbac.js';

/* ------------------------------------------------------- the organization */

/**
 * - `active` — live: its team's grants reach its locations.
 * - `suspended` — an administrator stopped it; its grants reach nothing.
 * - `closed` — its owners ended it and let every location go. Terminal.
 *
 * No `pending`: §27's Super Admin column names a hierarchy, an import engine
 * and the rest, and no approval step (q955). The plan cell and the flag decide
 * who may found one.
 */
export const ORGANIZATION_STATUSES = ['active', 'suspended', 'closed'] as const;
export const OrganizationStatusSchema = z.enum(ORGANIZATION_STATUSES);
export type OrganizationStatus = z.infer<typeof OrganizationStatusSchema>;

export const ORGANIZATION_STATUS_TRANSITIONS: Readonly<
  Record<OrganizationStatus, readonly OrganizationStatus[]>
> = {
  active: ['suspended', 'closed'],
  suspended: ['active', 'closed'],
  closed: [],
};

export function canTransitionOrganization(
  from: OrganizationStatus,
  to: OrganizationStatus,
): boolean {
  return ORGANIZATION_STATUS_TRANSITIONS[from].includes(to);
}

/** The only status in which an organization's grants reach its locations (ADR-141 §1). */
export const REACHING_ORGANIZATION_STATUSES: readonly OrganizationStatus[] = ['active'];

export const ORGANIZATION_DECISIONS = ['suspend', 'reinstate'] as const;
export const OrganizationDecisionSchema = z.enum(ORGANIZATION_DECISIONS);
export type OrganizationDecision = z.infer<typeof OrganizationDecisionSchema>;

export const ORGANIZATION_DECISION_SOURCES: Readonly<
  Record<OrganizationDecision, OrganizationStatus>
> = { suspend: 'active', reinstate: 'suspended' };
export const ORGANIZATION_DECISION_TARGETS: Readonly<
  Record<OrganizationDecision, OrganizationStatus>
> = { suspend: 'suspended', reinstate: 'active' };

export const ORGANIZATION_NAME_MAX = 200;
export const ORGANIZATION_DESCRIPTION_MAX = 2_000;

export const OrganizationSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    status: OrganizationStatusSchema,
    /** Active locations now. */
    locationCount: z.int().nonnegative(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Organization = z.infer<typeof OrganizationSchema>;

export const OrganizationCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(ORGANIZATION_NAME_MAX),
    description: z.string().trim().max(ORGANIZATION_DESCRIPTION_MAX).optional(),
  })
  .strict();
export type OrganizationCreateInput = z.infer<typeof OrganizationCreateInputSchema>;

export const OrganizationUpdateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(ORGANIZATION_NAME_MAX).optional(),
    description: z.string().trim().max(ORGANIZATION_DESCRIPTION_MAX).nullable().optional(),
  })
  .strict();
export type OrganizationUpdateInput = z.infer<typeof OrganizationUpdateInputSchema>;

/** `GET /me/organizations` — every organization this account holds a grant at, or in one of its location groups. */
export const MyOrganizationSchema = z
  .object({
    organization: OrganizationSchema,
    /** Role keys held at the organization itself. */
    roles: z.array(z.string()),
    /** Location groups this account holds a grant at, when it holds none at the organization. */
    locationGroupIds: z.array(IdSchema),
    /**
     * P101e · the permissions those roles confer **at the organization**, module
     * narrowing applied — what the console's navigation is drawn from, so it
     * names what the routes will ask rather than guessing from role names (the
     * `/me/networks` arrangement). Empty for an account that holds grants only at
     * location groups: a group grant reaches its locations, not the organization.
     */
    permissions: z.array(z.string()),
  })
  .strict();
export type MyOrganization = z.infer<typeof MyOrganizationSchema>;
export const MyOrganizationsSchema = z.object({ items: z.array(MyOrganizationSchema) }).strict();
export type MyOrganizations = z.infer<typeof MyOrganizationsSchema>;

/* ---------------------------------------------------------- the locations */

/**
 * - `active` — the business is one of the organization's locations.
 * - `removed` — the organization let it go.
 * - `left` — the business took itself out.
 */
export const ORGANIZATION_LOCATION_STATUSES = ['active', 'removed', 'left'] as const;
export const OrganizationLocationStatusSchema = z.enum(ORGANIZATION_LOCATION_STATUSES);
export type OrganizationLocationStatus = z.infer<typeof OrganizationLocationStatusSchema>;

/**
 * A location's own code inside its organization ("store number"), the key the
 * import engine finds it by. Unique per organization among active locations.
 * Letters, digits, `.`, `_` and `-`, so a spreadsheet cannot turn it into a
 * formula (the `csvCell` rule) and it never needs quoting.
 */
export const StoreCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u, 'Letters, digits, ".", "_" and "-", at most 64');
export type StoreCode = z.infer<typeof StoreCodeSchema>;

export const OrganizationLocationSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    /** The listing's name now; `null` when the listing is gone. */
    businessName: z.string().nullable(),
    storeCode: z.string().nullable(),
    status: OrganizationLocationStatusSchema,
    locationGroupIds: z.array(IdSchema),
    joinedAt: IsoDateTimeSchema,
    endedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type OrganizationLocation = z.infer<typeof OrganizationLocationSchema>;
export const OrganizationLocationListSchema = z
  .object({ items: z.array(OrganizationLocationSchema) })
  .strict();
export type OrganizationLocationList = z.infer<typeof OrganizationLocationListSchema>;

export const OrganizationLocationAddInputSchema = z
  .object({ businessId: IdSchema, storeCode: StoreCodeSchema.optional() })
  .strict();
export type OrganizationLocationAddInput = z.infer<typeof OrganizationLocationAddInputSchema>;

export const OrganizationLocationUpdateInputSchema = z
  .object({ storeCode: StoreCodeSchema.nullable() })
  .strict();
export type OrganizationLocationUpdateInput = z.infer<typeof OrganizationLocationUpdateInputSchema>;

/** `GET /businesses/:businessId/organization` — the organization a listing is in now. */
export const BusinessOrganizationSchema = z
  .object({
    organizationId: IdSchema,
    name: z.string(),
    status: OrganizationStatusSchema,
    locationId: IdSchema,
    storeCode: z.string().nullable(),
    joinedAt: IsoDateTimeSchema,
  })
  .strict();
export type BusinessOrganization = z.infer<typeof BusinessOrganizationSchema>;

/* ------------------------------------------------------ location groups */

export const LOCATION_GROUP_NAME_MAX = 120;

export const OrganizationLocationGroupSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    name: z.string(),
    /** The group's businesses that are active locations now. */
    businessIds: z.array(IdSchema),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type OrganizationLocationGroup = z.infer<typeof OrganizationLocationGroupSchema>;
export const OrganizationLocationGroupListSchema = z
  .object({ items: z.array(OrganizationLocationGroupSchema) })
  .strict();
export type OrganizationLocationGroupList = z.infer<typeof OrganizationLocationGroupListSchema>;

export const LocationGroupInputSchema = z
  .object({ name: z.string().trim().min(1).max(LOCATION_GROUP_NAME_MAX) })
  .strict();
export type LocationGroupInput = z.infer<typeof LocationGroupInputSchema>;

/** Replaces the group's members; each must be an active location of the organization. */
export const LocationGroupMembersInputSchema = z
  .object({ businessIds: z.array(IdSchema).max(5_000) })
  .strict();
export type LocationGroupMembersInput = z.infer<typeof LocationGroupMembersInputSchema>;

/* ------------------------------------------------------------- the team */

/**
 * A grant of one of §38's business roles at the organization (every location)
 * or at one of its location groups (that group's locations). `modules` narrows
 * it to dashboard sections, exactly as on one business's team.
 */
export const OrganizationTeamGrantSchema = z
  .object({
    /** The `user_roles` row — what `DELETE …/team/:assignmentId` names. */
    id: IdSchema,
    userId: IdSchema,
    role: z.string(),
    locationGroupId: IdSchema.nullable(),
    modules: z.array(BusinessModuleSchema),
    grantedAt: IsoDateTimeSchema,
  })
  .strict();
export type OrganizationTeamGrant = z.infer<typeof OrganizationTeamGrantSchema>;
export const OrganizationTeamSchema = z
  .object({ items: z.array(OrganizationTeamGrantSchema) })
  .strict();
export type OrganizationTeam = z.infer<typeof OrganizationTeamSchema>;

export const OrganizationTeamGrantInputSchema = z
  .object({
    userId: IdSchema,
    role: z.string().min(1),
    locationGroupId: IdSchema.optional(),
    modules: z.array(BusinessModuleSchema).optional(),
  })
  .strict();
export type OrganizationTeamGrantInput = z.infer<typeof OrganizationTeamGrantInputSchema>;

/* ------------------------------------------------------------ the admin */

export const AdminOrganizationListItemSchema = OrganizationSchema.extend({
  ownerUserId: IdSchema.nullable(),
  decisionNote: z.string().nullable(),
}).strict();
export type AdminOrganizationListItem = z.infer<typeof AdminOrganizationListItemSchema>;
export const AdminOrganizationListSchema = z
  .object({ items: z.array(AdminOrganizationListItemSchema), nextCursor: z.string().nullable() })
  .strict();
export type AdminOrganizationList = z.infer<typeof AdminOrganizationListSchema>;

export const OrganizationDecisionInputSchema = z
  .object({ decision: OrganizationDecisionSchema, note: z.string().trim().max(2_000).optional() })
  .strict();
export type OrganizationDecisionInput = z.infer<typeof OrganizationDecisionInputSchema>;

/* =======================================================================
 * The import engine — §27's "bulk updates" and its Super Admin "import engine"
 * ===================================================================== */

/**
 * The largest CSV a request may carry, in characters. A security bound, not a
 * product rule (the throttle-bucket arrangement): it sits under the API's
 * 256 kB JSON body limit, so a file this size always arrives whole.
 */
export const ORGANIZATION_IMPORT_MAX_CHARS = 200_000;

/**
 * The closed column catalogue. An unknown header is a problem, never silently
 * dropped — a file that misspells `hours` must not "succeed" by changing nothing.
 * An **empty cell leaves that field as it is**; bulk updates never clear (q959).
 *
 * `photos` is absent on purpose (q960): a photo enters JEIGER through the
 * upload pipeline (`MED-*`: magic bytes, pixel caps, moderation), and a URL
 * column would make the server fetch whatever a spreadsheet names.
 */
export const ORGANIZATION_IMPORT_COLUMNS = [
  /** A store code of the organization, or a business id. Required. */
  'location',
  'description',
  'phone',
  'website',
  'email',
  /** The whole week: `mon=09:00-17:00,18:00-22:00;tue=closed`. A day not named is closed. */
  'hours',
  /** One dated override: both cells or neither. */
  'special_hours_date',
  /** `closed`, or `10:00-14:00` (several joined by `,`). */
  'special_hours',
  /** Highlight keys joined by `|`. */
  'highlights',
  /** A custom CTA: both cells or neither. */
  'cta_action',
  'cta_label',
] as const;
export const OrganizationImportColumnSchema = z.enum(ORGANIZATION_IMPORT_COLUMNS);
export type OrganizationImportColumn = z.infer<typeof OrganizationImportColumnSchema>;

/** Which parts of a listing one row changes — the unit an apply reports on. */
export const ORGANIZATION_IMPORT_SECTIONS = [
  'profile',
  'hours',
  'special_hours',
  'highlights',
  'cta',
] as const;
export const OrganizationImportSectionSchema = z.enum(ORGANIZATION_IMPORT_SECTIONS);
export type OrganizationImportSection = z.infer<typeof OrganizationImportSectionSchema>;

const HoursIntervalWireSchema = z.object({ opens: z.string(), closes: z.string() }).strict();

/** One row's changes, already parsed and shaped as the listing services take them. */
export const OrganizationImportChangesSchema = z
  .object({
    profile: z
      .object({
        description: z.string().optional(),
        phone: z.string().optional(),
        website: z.string().optional(),
        email: z.string().optional(),
      })
      .strict()
      .optional(),
    hours: z.record(z.string(), z.array(HoursIntervalWireSchema)).optional(),
    specialHours: z
      .object({
        date: z.string(),
        closed: z.boolean(),
        intervals: z.array(HoursIntervalWireSchema),
      })
      .strict()
      .optional(),
    highlights: z.array(z.string()).optional(),
    cta: z.object({ action: BusinessActionSchema, label: z.string() }).strict().optional(),
  })
  .strict();
export type OrganizationImportChanges = z.infer<typeof OrganizationImportChangesSchema>;

export const OrganizationImportProblemSchema = z
  .object({
    /** The CSV record (the header is record 1), or `null` for the file as a whole. */
    record: z.int().positive().nullable(),
    column: z.string().nullable(),
    code: z.string(),
    message: z.string(),
  })
  .strict();
export type OrganizationImportProblem = z.infer<typeof OrganizationImportProblemSchema>;

export interface ParsedImportRow {
  readonly record: number;
  readonly location: string;
  readonly changes: OrganizationImportChanges;
}

export interface ParsedImport {
  readonly rows: readonly ParsedImportRow[];
  /** Problems by record; a row with any problem is not in `rows`. */
  readonly problems: readonly OrganizationImportProblem[];
}

/* ------------------------------------------------------------- CSV */

export type CsvParse =
  | { readonly ok: true; readonly records: readonly (readonly string[])[] }
  | { readonly ok: false; readonly message: string };

/**
 * RFC 4180 with the tolerances real spreadsheets need: a leading BOM, CRLF or
 * LF line ends, a missing final line end, and `""` inside a quoted cell. A
 * quote inside an unquoted cell, or text after a closing quote, is refused
 * rather than guessed at. Wholly empty lines are dropped.
 *
 * Cells are returned **as written** — `csvCell`'s leading `'` (the formula
 * guard on export) is not stripped, because nothing here is ever evaluated.
 */
export function parseCsv(text: string): CsvParse {
  const source = text.startsWith('﻿') ? text.slice(1) : text;
  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quoted = false;
  let afterQuote = false;
  let index = 0;

  const endCell = (): void => {
    record.push(cell);
    cell = '';
    afterQuote = false;
  };
  const endRecord = (): void => {
    endCell();
    if (!(record.length === 1 && record[0] === '')) records.push(record);
    record = [];
  };

  while (index < source.length) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 2;
          continue;
        }
        quoted = false;
        afterQuote = true;
        index += 1;
        continue;
      }
      cell += char;
      index += 1;
      continue;
    }
    if (char === ',') {
      endCell();
      index += 1;
      continue;
    }
    if (char === '\r' || char === '\n') {
      endRecord();
      index += char === '\r' && source[index + 1] === '\n' ? 2 : 1;
      continue;
    }
    if (afterQuote) {
      return { ok: false, message: `Text after a closing quote in record ${records.length + 1}.` };
    }
    if (char === '"') {
      if (cell !== '') {
        return {
          ok: false,
          message: `A quote inside an unquoted cell in record ${records.length + 1}.`,
        };
      }
      quoted = true;
      index += 1;
      continue;
    }
    cell += char;
    index += 1;
  }
  if (quoted) return { ok: false, message: 'The file ends inside a quoted cell.' };
  if (cell !== '' || record.length > 0 || afterQuote) endRecord();
  return { ok: true, records };
}

/* ------------------------------------------------------------- cells */

const WEEKDAYS: Readonly<Record<string, string>> = {
  sun: '0',
  mon: '1',
  tue: '2',
  wed: '3',
  thu: '4',
  fri: '5',
  sat: '6',
};

const INTERVAL = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/u;

function intervalsOf(text: string): HoursInterval[] | undefined {
  const intervals: HoursInterval[] = [];
  for (const part of text.split(',')) {
    const match = INTERVAL.exec(part.trim());
    if (match === null) return undefined;
    intervals.push({ opens: match[1] ?? '', closes: match[2] ?? '' });
  }
  return intervals;
}

/** `mon=09:00-17:00,18:00-22:00;tue=closed` → weekly hours, or the reason it is not. */
export function parseHoursCell(
  text: string,
): { ok: true; hours: WeeklyHours } | { ok: false; message: string } {
  const hours: Record<string, HoursInterval[]> = {};
  for (const part of text.split(';')) {
    const entry = part.trim();
    if (entry === '') continue;
    const [dayText, value] = entry.split('=', 2);
    const day = WEEKDAYS[(dayText ?? '').trim().toLowerCase()];
    if (day === undefined)
      return { ok: false, message: `"${dayText ?? ''}" is not a weekday (sun…sat).` };
    if (hours[day] !== undefined)
      return { ok: false, message: `"${dayText ?? ''}" is named twice.` };
    const spec = (value ?? '').trim().toLowerCase();
    if (spec === 'closed') {
      hours[day] = [];
      continue;
    }
    const intervals = intervalsOf(spec);
    if (intervals === undefined) {
      return { ok: false, message: `"${value ?? ''}" is not "closed" or HH:MM-HH:MM.` };
    }
    hours[day] = intervals;
  }
  const parsed = WeeklyHoursSchema.safeParse(hours);
  if (!parsed.success) return { ok: false, message: 'Those opening hours are not well formed.' };
  for (const [day, intervals] of Object.entries(parsed.data)) {
    if (findOverlappingIntervals(intervals ?? []) !== undefined) {
      return { ok: false, message: `Two opening times on day ${day} overlap.` };
    }
  }
  return { ok: true, hours: parsed.data };
}

/* ------------------------------------------------------------- rows */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Is `location` a business id (rather than a store code)? */
export function isBusinessIdReference(location: string): boolean {
  return UUID.test(location);
}

const EmailCellSchema = z.email().max(320);
const WebsiteCellSchema = z.url().max(500);

/** A refusal of the file as a whole: no rows, one problem with no record. */
function wholeFile(code: string, message: string): ParsedImport {
  return { rows: [], problems: [{ record: null, column: null, code, message }] };
}

/**
 * The whole of the dry run that needs no database: the header against
 * {@link ORGANIZATION_IMPORT_COLUMNS}, every cell against the schema the
 * listing service will apply, the both-or-neither pairs, and the row cap.
 * Whether a location exists, whether the importer may edit it, and the
 * rules that live in configuration (lengths, the highlight vocabulary) are
 * the server's half — which is why an apply can still refuse a row this
 * passes, and says so on that row.
 */
export function parseOrganizationImport(text: string, maxRows: number): ParsedImport {
  const problems: OrganizationImportProblem[] = [];

  if (text.length > ORGANIZATION_IMPORT_MAX_CHARS) {
    return wholeFile(
      'too_large',
      `A file may hold at most ${ORGANIZATION_IMPORT_MAX_CHARS} characters.`,
    );
  }
  const csv = parseCsv(text);
  if (!csv.ok) return wholeFile('malformed', csv.message);
  const [header, ...body] = csv.records;
  if (header === undefined) return wholeFile('empty', 'The file has no header row.');
  if (body.length === 0) return wholeFile('empty', 'The file has a header and no rows.');
  if (body.length > maxRows)
    return wholeFile('too_many_rows', `A file may hold at most ${maxRows} rows.`);

  const columns = header.map((name) => name.trim().toLowerCase());
  const seen = new Set<string>();
  for (const column of columns) {
    if (!(ORGANIZATION_IMPORT_COLUMNS as readonly string[]).includes(column)) {
      problems.push({
        record: 1,
        column,
        code: 'unknown_column',
        message: `"${column}" is not a column this import reads.`,
      });
    } else if (seen.has(column)) {
      problems.push({
        record: 1,
        column,
        code: 'duplicate_column',
        message: `"${column}" appears twice.`,
      });
    }
    seen.add(column);
  }
  if (!seen.has('location')) {
    problems.push({
      record: 1,
      column: 'location',
      code: 'missing_column',
      message: 'Every file needs a "location" column.',
    });
  }
  if (problems.length > 0) return { rows: [], problems };

  const rows: ParsedImportRow[] = [];
  body.forEach((cells, offset) => {
    const record = offset + 2;
    if (cells.length !== columns.length) {
      problems.push({
        record,
        column: null,
        code: 'cell_count',
        message: `Record ${record} has ${cells.length} cells; the header has ${columns.length}.`,
      });
      return;
    }
    const value = (column: OrganizationImportColumn): string => {
      const at = columns.indexOf(column);
      return at === -1 ? '' : (cells[at] ?? '').trim();
    };
    const rowProblems: OrganizationImportProblem[] = [];
    const refuse = (column: string, code: string, message: string): void => {
      rowProblems.push({ record, column, code, message });
    };

    const location = value('location');
    if (location === '') refuse('location', 'required', 'Every row names a location.');
    else if (!isBusinessIdReference(location) && !StoreCodeSchema.safeParse(location).success) {
      refuse('location', 'invalid', `"${location}" is neither a store code nor a business id.`);
    }

    const changes: {
      profile?: { description?: string; phone?: string; website?: string; email?: string };
      hours?: WeeklyHours;
      specialHours?: { date: string; closed: boolean; intervals: HoursInterval[] };
      highlights?: string[];
      cta?: { action: BusinessAction; label: string };
    } = {};
    const profile: { description?: string; phone?: string; website?: string; email?: string } = {};

    const description = value('description');
    if (description !== '') profile.description = description;
    const phone = value('phone');
    if (phone !== '') {
      if (PhoneNumberSchema.safeParse(phone).success) profile.phone = phone;
      else refuse('phone', 'invalid', 'A phone number is E.164, for example +14155550123.');
    }
    const website = value('website');
    if (website !== '') {
      if (WebsiteCellSchema.safeParse(website).success) profile.website = website;
      else refuse('website', 'invalid', 'A website is a full URL.');
    }
    const email = value('email');
    if (email !== '') {
      if (EmailCellSchema.safeParse(email).success) profile.email = email;
      else refuse('email', 'invalid', 'That is not an email address.');
    }
    if (Object.keys(profile).length > 0) changes.profile = profile;

    const hours = value('hours');
    if (hours !== '') {
      const parsed = parseHoursCell(hours);
      if (parsed.ok) changes.hours = parsed.hours;
      else refuse('hours', 'invalid', parsed.message);
    }

    const specialDate = value('special_hours_date');
    const special = value('special_hours');
    if ((specialDate === '') !== (special === '')) {
      refuse(
        specialDate === '' ? 'special_hours_date' : 'special_hours',
        'pair',
        'Special hours need both a date and the hours.',
      );
    } else if (specialDate !== '') {
      const date = CalendarDateSchema.safeParse(specialDate);
      if (!date.success) refuse('special_hours_date', 'invalid', 'A date is YYYY-MM-DD.');
      const closed = special.toLowerCase() === 'closed';
      const intervals = closed ? [] : intervalsOf(special.toLowerCase());
      if (
        intervals === undefined ||
        (!closed && findOverlappingIntervals(intervals) !== undefined)
      ) {
        refuse(
          'special_hours',
          'invalid',
          '"closed", or HH:MM-HH:MM intervals that do not overlap.',
        );
      } else if (date.success) {
        changes.specialHours = { date: date.data, closed, intervals };
      }
    }

    const highlights = value('highlights');
    if (highlights !== '') {
      const keys = highlights.split('|').map((key) => key.trim());
      if (keys.some((key) => key === ''))
        refuse('highlights', 'invalid', 'Highlight keys are joined by "|" with none empty.');
      else changes.highlights = [...new Set(keys)];
    }

    const ctaAction = value('cta_action');
    const ctaLabel = value('cta_label');
    if ((ctaAction === '') !== (ctaLabel === '')) {
      refuse(
        ctaAction === '' ? 'cta_action' : 'cta_label',
        'pair',
        'A call to action needs both an action and a label.',
      );
    } else if (ctaAction !== '') {
      const action = BusinessActionSchema.safeParse(ctaAction);
      if (!action.success || !CUSTOM_CTA_ACTIONS.includes(action.data)) {
        refuse('cta_action', 'invalid', `"${ctaAction}" is not an action a business may promote.`);
      } else if (ctaLabel.length > 40) {
        refuse('cta_label', 'invalid', 'A button label is at most 40 characters.');
      } else {
        changes.cta = { action: action.data, label: ctaLabel };
      }
    }

    if (rowProblems.length === 0 && Object.keys(changes).length === 0) {
      refuse('location', 'no_changes', 'This row changes nothing.');
    }
    if (rowProblems.length > 0) {
      problems.push(...rowProblems);
      return;
    }
    rows.push({ record, location, changes });
  });

  const byLocation = new Map<string, number>();
  for (const row of rows) {
    const earlier = byLocation.get(row.location.toLowerCase());
    if (earlier !== undefined) {
      problems.push({
        record: row.record,
        column: 'location',
        code: 'duplicate_location',
        message: `Record ${earlier} already updates this location.`,
      });
    } else {
      byLocation.set(row.location.toLowerCase(), row.record);
    }
  }
  const duplicates = new Set(
    problems
      .filter((problem) => problem.code === 'duplicate_location')
      .map((problem) => problem.record),
  );
  return { rows: rows.filter((row) => !duplicates.has(row.record)), problems };
}

/** The sections one row's changes touch, in a fixed order. */
export function importSectionsOf(changes: OrganizationImportChanges): OrganizationImportSection[] {
  const sections: OrganizationImportSection[] = [];
  if (changes.profile !== undefined) sections.push('profile');
  if (changes.hours !== undefined) sections.push('hours');
  if (changes.specialHours !== undefined) sections.push('special_hours');
  if (changes.highlights !== undefined) sections.push('highlights');
  if (changes.cta !== undefined) sections.push('cta');
  return sections;
}

/* ------------------------------------------------------------- the wire */

/**
 * - `validated` — parsed and checked; nothing written to any listing.
 * - `applied` — each valid row was written (or refused) one listing at a time.
 * - `discarded` — the importer threw it away.
 */
export const ORGANIZATION_IMPORT_STATUSES = ['validated', 'applied', 'discarded'] as const;
export const OrganizationImportStatusSchema = z.enum(ORGANIZATION_IMPORT_STATUSES);
export type OrganizationImportStatus = z.infer<typeof OrganizationImportStatusSchema>;

export const OrganizationImportRowSchema = z
  .object({
    record: z.int().positive(),
    location: z.string(),
    businessId: IdSchema,
    sections: z.array(OrganizationImportSectionSchema),
    changes: OrganizationImportChangesSchema,
  })
  .strict();
export type OrganizationImportRow = z.infer<typeof OrganizationImportRowSchema>;

export const ORGANIZATION_IMPORT_OUTCOMES = ['applied', 'partial', 'refused'] as const;
export const OrganizationImportOutcomeSchema = z.enum(ORGANIZATION_IMPORT_OUTCOMES);
export type OrganizationImportOutcome = z.infer<typeof OrganizationImportOutcomeSchema>;

export const OrganizationImportResultSchema = z
  .object({
    record: z.int().positive(),
    businessId: IdSchema,
    outcome: OrganizationImportOutcomeSchema,
    applied: z.array(OrganizationImportSectionSchema),
    /** Each section refused, and why — the listing service's own words. */
    refused: z.array(
      z.object({ section: OrganizationImportSectionSchema, message: z.string() }).strict(),
    ),
  })
  .strict();
export type OrganizationImportResult = z.infer<typeof OrganizationImportResultSchema>;

export const OrganizationImportSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    status: OrganizationImportStatusSchema,
    /** Rows that passed the dry run, to be applied. */
    rows: z.array(OrganizationImportRowSchema),
    /** Every refusal of the dry run; a row with one is not in `rows`. */
    problems: z.array(OrganizationImportProblemSchema),
    results: z.array(OrganizationImportResultSchema).nullable(),
    createdBy: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    appliedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type OrganizationImport = z.infer<typeof OrganizationImportSchema>;

export const OrganizationImportListSchema = z
  .object({
    items: z.array(
      OrganizationImportSchema.pick({
        id: true,
        status: true,
        createdBy: true,
        createdAt: true,
        appliedAt: true,
      })
        .extend({ rowCount: z.int().nonnegative(), problemCount: z.int().nonnegative() })
        .strict(),
    ),
  })
  .strict();
export type OrganizationImportList = z.infer<typeof OrganizationImportListSchema>;

export const OrganizationImportInputSchema = z
  .object({ csv: z.string().min(1).max(ORGANIZATION_IMPORT_MAX_CHARS) })
  .strict();
export type OrganizationImportInput = z.infer<typeof OrganizationImportInputSchema>;
