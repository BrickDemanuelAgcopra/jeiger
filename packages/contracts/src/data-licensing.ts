/**
 * Data licensing (TASK-106d · `MON-3` "data licensing"; feature map §39 "Data
 * licensing (reviews, location data, product/event/attendance insights,
 * anonymized aggregates)": Enterprises "Request dataset / license" · Super
 * Admin "Dataset catalog, licensing terms, anonymization & consent rules,
 * delivery (feed/export), license invoicing, audit"; ADR-165).
 *
 * What lives here, because a property test can hold it still:
 *
 * - **a source's columns** — a dimension (what a cell is grouped by) or a
 *   measure (what a cell sums), never an identifier: a column whose name reads
 *   as one ({@link isIdentifierColumnName}) is refused wherever a column is
 *   declared, so no dataset can be defined over one;
 * - **the anonymisation** — {@link anonymiseFacts} / {@link DatasetAccumulator}:
 *   one fact per person and thing, grouped by the dataset's dimensions, each
 *   cell counting **distinct people**; a cell with fewer than `k` people is
 *   suppressed whole (its measures with it), and nothing a person can be found
 *   by — the subject id — is ever in the output;
 * - **consent** — {@link dataLicensingIncludes}: `opt_in` includes only people
 *   who said yes, `opt_out` everybody but those who said no; the basis is a
 *   `config` row and ships `opt_in` (the direction that shows less);
 * - a dataset's machine, a licence's machine and its terms, and the delivery
 *   period a release is made for ({@link dataReleasePeriodOf}).
 *
 * No number here decides who is safe to publish. The floor is
 * `data_licensing.k_min`, which ships with **no default**: until an
 * administrator writes one, nothing can be released (PRD §12 q1116).
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Columns
 * ---------------------------------------------------------------------------
 */

export const DATASET_COLUMN_ROLES = ['dimension', 'measure'] as const;
export const DatasetColumnRoleSchema = z.enum(DATASET_COLUMN_ROLES);
export type DatasetColumnRole = z.infer<typeof DatasetColumnRoleSchema>;

/**
 * The column every released row carries: how many distinct people the cell
 * holds. Reserved, so no source can declare it.
 */
export const DATASET_SUBJECTS_COLUMN = 'subjects';

/**
 * The words that make a column an identifier, matched against the name's
 * `_`-separated parts: `id`, `user_id`, `email`, `home_address`,
 * `latitude`… A source may not declare one, so no dataset can select one.
 * It is a list of words rather than a judgement because it has to hold for
 * every source somebody adds later without anybody reading it.
 */
export const IDENTIFIER_NAME_PARTS = [
  'id',
  'uuid',
  'user',
  'account',
  'author',
  'email',
  'phone',
  'name',
  'username',
  'handle',
  'address',
  'street',
  'postcode',
  'zip',
  'ip',
  'device',
  'token',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'birth',
  'birthday',
  'dob',
  'text',
] as const;

const IDENTIFIER_PARTS: ReadonlySet<string> = new Set(IDENTIFIER_NAME_PARTS);

/** Does this column name read as an identifier? */
export function isIdentifierColumnName(name: string): boolean {
  return name
    .toLowerCase()
    .split('_')
    .some((part) => IDENTIFIER_PARTS.has(part));
}

/** `rating`, `entity_type`, `month` — lower snake case, short. */
export const DatasetColumnNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/u)
  .refine((name) => name !== DATASET_SUBJECTS_COLUMN, { message: 'subjects is reserved' })
  .refine((name) => !isIdentifierColumnName(name), { message: 'an identifier is never a column' });

export const DatasetSourceColumnSchema = z
  .object({
    name: DatasetColumnNameSchema,
    role: DatasetColumnRoleSchema,
    description: z.string().trim().min(1).max(500),
  })
  .strict();
export type DatasetSourceColumn = z.infer<typeof DatasetSourceColumnSchema>;

/** `reviews.ratings` — the owning module, a dot, what it is. */
export const DatasetSourceKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_.]*$/u)
  .max(64);

/**
 * What an owning module offers to the catalogue. `subject` says what one
 * person in it is ("the author of a review") — the thing `k` counts.
 */
export const DatasetSourceSchema = z
  .object({
    key: DatasetSourceKeySchema,
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(1000),
    subject: z.string().trim().min(1).max(120),
    columns: z.array(DatasetSourceColumnSchema).min(1).max(40),
  })
  .strict()
  .superRefine((source, context) => {
    for (const problem of sourceColumnProblems(source.columns)) {
      context.addIssue({ code: 'custom', message: problem, path: ['columns'] });
    }
  });
export type DatasetSource = z.infer<typeof DatasetSourceSchema>;

/** Why a source's columns cannot be offered, or nothing. */
export function sourceColumnProblems(columns: readonly DatasetSourceColumn[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const column of columns) {
    if (seen.has(column.name)) problems.push(`${column.name} is declared twice`);
    seen.add(column.name);
    if (isIdentifierColumnName(column.name)) {
      problems.push(`${column.name} reads as an identifier`);
    }
  }
  if (!columns.some((column) => column.role === 'dimension')) {
    problems.push('a source needs at least one dimension');
  }
  return problems;
}

/*
 * ---------------------------------------------------------------------------
 * Facts and the anonymisation
 * ---------------------------------------------------------------------------
 */

/**
 * One row a source answers: whose it is (only ever read to count people and to
 * ask their consent), its dimension values and its measures. A source states
 * dimensions already coarse — a month, never an instant; a city, never a
 * street — because the cell is the finest thing a licensee can see.
 */
export interface DatasetFact {
  readonly subjectId: string;
  readonly dims: Readonly<Record<string, string | null>>;
  readonly measures: Readonly<Record<string, number>>;
}

/** What a dataset selects from its source. */
export interface DatasetSelection {
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
}

/** A released column: a dimension, the people count, or a measure's sum. */
export const DATA_RELEASE_COLUMN_ROLES = ['dimension', 'subjects', 'measure'] as const;
export const DataReleaseColumnSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/u),
    role: z.enum(DATA_RELEASE_COLUMN_ROLES),
  })
  .strict();
export type DataReleaseColumn = z.infer<typeof DataReleaseColumnSchema>;

export const DataReleaseCellSchema = z.union([z.string().max(200), z.int(), z.null()]);
export type DataReleaseCell = z.infer<typeof DataReleaseCellSchema>;

/** What the anonymisation answers: the table, and how many cells it withheld. */
export interface AnonymisedTable {
  readonly columns: DataReleaseColumn[];
  readonly rows: DataReleaseCell[][];
  /** Cells holding fewer than `k` people, withheld whole. Never how many people. */
  readonly suppressedCells: number;
}

/** A fact that does not fit its source's declaration. Thrown, never skipped: a source is wrong. */
export class DatasetFactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetFactError';
  }
}

interface Cell {
  readonly values: (string | null)[];
  readonly subjects: Set<string>;
  readonly sums: number[];
}

/**
 * The anonymisation, fed one fact at a time so a release can read its source
 * page by page. `add` takes only facts the caller has already found consented
 * ({@link dataLicensingIncludes}); `finish` groups, counts distinct people and
 * suppresses every cell below `k`.
 *
 * A person counts **once per cell**, however many facts they have there —
 * otherwise one prolific reviewer would make a cell look like five people.
 */
export class DatasetAccumulator {
  private readonly cells = new Map<string, Cell>();

  constructor(private readonly selection: DatasetSelection) {
    if (selection.dimensions.length === 0) {
      throw new DatasetFactError('a dataset needs at least one dimension');
    }
    for (const name of [...selection.dimensions, ...selection.measures]) {
      if (isIdentifierColumnName(name) || name === DATASET_SUBJECTS_COLUMN) {
        throw new DatasetFactError(`${name} is never a released column`);
      }
    }
  }

  add(fact: DatasetFact): void {
    const values = this.selection.dimensions.map((name) => {
      const value = fact.dims[name];
      if (value === undefined) throw new DatasetFactError(`a fact has no ${name}`);
      if (value !== null && value.length > 200) {
        throw new DatasetFactError(`${name} is longer than a dimension value can be`);
      }
      return value;
    });
    const amounts = this.selection.measures.map((name) => {
      const value = fact.measures[name];
      if (value === undefined || !Number.isSafeInteger(value)) {
        throw new DatasetFactError(`${name} is not a whole number`);
      }
      return value;
    });
    const key = JSON.stringify(values);
    let cell = this.cells.get(key);
    if (cell === undefined) {
      cell = { values, subjects: new Set(), sums: amounts.map(() => 0) };
      this.cells.set(key, cell);
    }
    cell.subjects.add(fact.subjectId);
    for (const [index, amount] of amounts.entries()) {
      cell.sums[index] = (cell.sums[index] ?? 0) + amount;
    }
  }

  finish(k: number): AnonymisedTable {
    if (!Number.isInteger(k) || k < DATA_LICENSING_K_FLOOR) {
      throw new DatasetFactError(`k must be a whole number of at least ${DATA_LICENSING_K_FLOOR}`);
    }
    const columns: DataReleaseColumn[] = [
      ...this.selection.dimensions.map((name) => ({ name, role: 'dimension' as const })),
      { name: DATASET_SUBJECTS_COLUMN, role: 'subjects' as const },
      ...this.selection.measures.map((name) => ({ name, role: 'measure' as const })),
    ];
    let suppressedCells = 0;
    const kept: Cell[] = [];
    for (const cell of this.cells.values()) {
      if (cell.subjects.size >= k) kept.push(cell);
      else suppressedCells += 1;
    }
    kept.sort((a, b) => compareValues(a.values, b.values));
    const rows = kept.map((cell): DataReleaseCell[] =>
      ([] as DataReleaseCell[]).concat(cell.values, [cell.subjects.size], cell.sums),
    );
    return { columns, rows, suppressedCells };
  }
}

/** `null` first, then by code point — a release's rows in an order a diff can follow. */
function compareValues(a: readonly (string | null)[], b: readonly (string | null)[]): number {
  for (const [index, left] of a.entries()) {
    const right = b[index] ?? null;
    if (left === right) continue;
    if (left === null) return -1;
    if (right === null) return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

/**
 * The whole anonymisation over facts in hand: consent first, then
 * {@link DatasetAccumulator}. The release service is this function read page
 * by page.
 */
export function anonymiseFacts(
  facts: readonly DatasetFact[],
  selection: DatasetSelection,
  k: number,
  included: (subjectId: string) => boolean,
): AnonymisedTable {
  const accumulator = new DatasetAccumulator(selection);
  for (const fact of facts) {
    if (included(fact.subjectId)) accumulator.add(fact);
  }
  return accumulator.finish(k);
}

/**
 * The lowest `k` anything accepts. One person in a cell is that person; two
 * can each subtract themselves. `data_licensing.k_min` decides the real floor.
 */
export const DATA_LICENSING_K_FLOOR = 2;
/** The highest `k` a dataset may ask for — far past any population a cell holds. */
export const DATA_LICENSING_K_CEILING = 1_000;

/** The `k` a release is made with: the dataset's, never below the configured floor. */
export function effectiveK(datasetK: number, kMin: number): number {
  return Math.max(datasetK, kMin, DATA_LICENSING_K_FLOOR);
}

/*
 * ---------------------------------------------------------------------------
 * Consent
 * ---------------------------------------------------------------------------
 */

/**
 * `opt_in`: a person is in a dataset only once they said yes. `opt_out`:
 * everybody is, until they say no. Ships `opt_in` (q1117).
 */
export const DATA_LICENSING_CONSENT_BASES = ['opt_in', 'opt_out'] as const;
export const DataLicensingConsentBasisSchema = z.enum(DATA_LICENSING_CONSENT_BASES);
export type DataLicensingConsentBasis = z.infer<typeof DataLicensingConsentBasisSchema>;

/** Is a person with this decision (`null`: never asked) in a release made under this basis? */
export function dataLicensingIncludes(
  basis: DataLicensingConsentBasis,
  granted: boolean | null,
): boolean {
  return basis === 'opt_in' ? granted === true : granted !== false;
}

/** `GET /me/data-licensing/consent`. */
export const DataLicensingConsentSchema = z
  .object({
    /** What this person said; `null` when they never said. */
    granted: z.boolean().nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
    basis: DataLicensingConsentBasisSchema,
    /** Whether a release made now would count them. */
    included: z.boolean(),
  })
  .strict();
export type DataLicensingConsent = z.infer<typeof DataLicensingConsentSchema>;

/**
 * Which sentence explains a person's consent switch (TASK-106r; moved here for
 * the phone, TASK-106h): their own answer, or — never answered — the basis's
 * rule for silence. The switch itself shows `included`.
 */
export const DATA_LICENSING_CONSENT_STATES = [
  'said_yes',
  'said_no',
  'silent_opt_in',
  'silent_opt_out',
] as const;
export type DataLicensingConsentState = (typeof DATA_LICENSING_CONSENT_STATES)[number];

export function dataLicensingConsentState(
  consent: Pick<DataLicensingConsent, 'granted' | 'basis'>,
): DataLicensingConsentState {
  if (consent.granted === true) return 'said_yes';
  if (consent.granted === false) return 'said_no';
  return consent.basis === 'opt_in' ? 'silent_opt_in' : 'silent_opt_out';
}

/** `PUT /me/data-licensing/consent`. */
export const DataLicensingConsentWriteSchema = z.object({ granted: z.boolean() }).strict();
export type DataLicensingConsentWrite = z.infer<typeof DataLicensingConsentWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Datasets
 * ---------------------------------------------------------------------------
 */

/** `draft` → `published` → `retired`. Only a draft is edited; only a published one is licensed. */
export const DATASET_STATUSES = ['draft', 'published', 'retired'] as const;
export const DatasetStatusSchema = z.enum(DATASET_STATUSES);
export type DatasetStatus = z.infer<typeof DatasetStatusSchema>;

export const DATASET_ACTIONS = ['publish', 'retire'] as const;
export const DatasetActionSchema = z.enum(DATASET_ACTIONS);
export type DatasetAction = z.infer<typeof DatasetActionSchema>;

const DATASET_TRANSITIONS: Readonly<
  Record<DatasetStatus, Partial<Record<DatasetAction, DatasetStatus>>>
> = {
  draft: { publish: 'published', retire: 'retired' },
  published: { retire: 'retired' },
  retired: {},
};

export function datasetTransition(
  from: DatasetStatus,
  action: DatasetAction,
): DatasetStatus | null {
  return DATASET_TRANSITIONS[from][action] ?? null;
}

const ColumnListSchema = z
  .array(DatasetColumnNameSchema)
  .max(20)
  .refine((names) => new Set(names).size === names.length, { message: 'a column is listed twice' });

/** What an administrator writes: which source, which of its columns, and `k`. */
export const DatasetWriteSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9-]{2,63}$/u),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(2000),
    source: DatasetSourceKeySchema,
    dimensions: ColumnListSchema.min(1),
    measures: ColumnListSchema,
    k: z.int().min(DATA_LICENSING_K_FLOOR).max(DATA_LICENSING_K_CEILING),
  })
  .strict();
export type DatasetWrite = z.infer<typeof DatasetWriteSchema>;

/** Why a selection does not fit its source, or nothing. */
export function datasetSelectionProblems(
  source: Pick<DatasetSource, 'columns'>,
  selection: DatasetSelection,
): string[] {
  const roleOf = new Map(source.columns.map((column) => [column.name, column.role]));
  const problems: string[] = [];
  for (const name of selection.dimensions) {
    if (roleOf.get(name) !== 'dimension') problems.push(`${name} is not a dimension of the source`);
  }
  for (const name of selection.measures) {
    if (roleOf.get(name) !== 'measure') problems.push(`${name} is not a measure of the source`);
  }
  return problems;
}

export const DatasetTransitionSchema = z.object({ action: DatasetActionSchema }).strict();
export type DatasetTransition = z.infer<typeof DatasetTransitionSchema>;

/** A dataset as a licensee sees it: what it is and what it holds, never how it is built. */
export const DatasetSchema = z
  .object({
    id: IdSchema,
    key: z.string(),
    title: z.string(),
    description: z.string(),
    status: DatasetStatusSchema,
    columns: z.array(DataReleaseColumnSchema),
    k: z.int(),
    publishedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type Dataset = z.infer<typeof DatasetSchema>;

/** The console's dataset: its source and who wrote it. */
export const AdminDatasetSchema = DatasetSchema.extend({
  source: z.string(),
  dimensions: z.array(z.string()),
  measures: z.array(z.string()),
  createdBy: IdSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  retiredAt: IsoDateTimeSchema.nullable(),
}).strict();
export type AdminDataset = z.infer<typeof AdminDatasetSchema>;

export const DatasetListSchema = z
  .object({ items: z.array(DatasetSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type DatasetList = z.infer<typeof DatasetListSchema>;

export const AdminDatasetListSchema = z
  .object({ items: z.array(AdminDatasetSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AdminDatasetList = z.infer<typeof AdminDatasetListSchema>;

export const DatasetSourceListSchema = z.object({ items: z.array(DatasetSourceSchema) }).strict();
export type DatasetSourceList = z.infer<typeof DatasetSourceListSchema>;

/**
 * `GET /admin/datasets/:id/preview` — what a release made now would hold,
 * without its rows: the console's check before publishing.
 */
export const DatasetPreviewSchema = z
  .object({
    k: z.int(),
    basis: DataLicensingConsentBasisSchema,
    rowCount: z.int().nonnegative(),
    suppressedCells: z.int().nonnegative(),
  })
  .strict();
export type DatasetPreview = z.infer<typeof DatasetPreviewSchema>;

/*
 * ---------------------------------------------------------------------------
 * Licences
 * ---------------------------------------------------------------------------
 */

/** `export`: one release. `feed`: one release per period while the licence is in force. */
export const DATA_LICENCE_DELIVERIES = ['export', 'feed'] as const;
export const DataLicenceDeliverySchema = z.enum(DATA_LICENCE_DELIVERIES);
export type DataLicenceDelivery = z.infer<typeof DataLicenceDeliverySchema>;

export const DATA_FEED_CADENCES = ['weekly', 'monthly'] as const;
export const DataFeedCadenceSchema = z.enum(DATA_FEED_CADENCES);
export type DataFeedCadence = z.infer<typeof DataFeedCadenceSchema>;

/**
 * `requested` → `offered` → `active` → `expired` | `terminated`; a request or
 * an offer can be `declined` (by JEIGER) or `withdrawn` (by the licensee).
 */
export const DATA_LICENCE_STATUSES = [
  'requested',
  'offered',
  'active',
  'declined',
  'withdrawn',
  'expired',
  'terminated',
] as const;
export const DataLicenceStatusSchema = z.enum(DATA_LICENCE_STATUSES);
export type DataLicenceStatus = z.infer<typeof DataLicenceStatusSchema>;

/**
 * A licence's standing with its invoices, **beside** its state: `past_due`
 * while any invoice of it has failed — delivery stops until it is paid — and
 * `current` otherwise. No administrator decides it and paying ends it (the
 * P106b rule).
 */
export const DATA_LICENCE_BILLING_STATUSES = ['current', 'past_due'] as const;
export const DataLicenceBillingStatusSchema = z.enum(DATA_LICENCE_BILLING_STATUSES);
export type DataLicenceBillingStatus = z.infer<typeof DataLicenceBillingStatusSchema>;

/** The statuses that hold the one open licence a business may have per dataset. */
export const DATA_LICENCE_OPEN_STATUSES = ['requested', 'offered', 'active'] as const;

/** The statuses whose terms are what somebody agreed to, and never change. */
export const DATA_LICENCE_AGREED_STATUSES = ['active', 'expired', 'terminated'] as const;

export const DATA_LICENCE_ACTIONS = [
  'offer',
  'decline',
  'accept',
  'withdraw',
  'terminate',
  'expire',
] as const;
export type DataLicenceAction = (typeof DATA_LICENCE_ACTIONS)[number];

/** Who may take each action: JEIGER's staff, the licensee's people, or the clock. */
export const DATA_LICENCE_ACTORS: Readonly<
  Record<DataLicenceAction, 'admin' | 'licensee' | 'system'>
> = {
  offer: 'admin',
  decline: 'admin',
  terminate: 'admin',
  accept: 'licensee',
  withdraw: 'licensee',
  expire: 'system',
};

const DATA_LICENCE_TRANSITIONS: Readonly<
  Record<DataLicenceStatus, Partial<Record<DataLicenceAction, DataLicenceStatus>>>
> = {
  // Offering again replaces the terms on the table; nothing has been agreed.
  requested: { offer: 'offered', decline: 'declined', withdraw: 'withdrawn' },
  offered: { offer: 'offered', decline: 'declined', withdraw: 'withdrawn', accept: 'active' },
  active: { terminate: 'terminated', expire: 'expired' },
  declined: {},
  withdrawn: {},
  expired: {},
  terminated: {},
};

export function dataLicenceTransition(
  from: DataLicenceStatus,
  action: DataLicenceAction,
): DataLicenceStatus | null {
  return DATA_LICENCE_TRANSITIONS[from][action] ?? null;
}

const PurposeSchema = z.string().trim().min(10).max(2000);

/** A business asking for a dataset (feature map §39 "Request dataset / license"). */
export const DataLicenceRequestSchema = z
  .object({
    datasetId: IdSchema,
    /** What the data is for — read by the people who decide. */
    purpose: PurposeSchema,
    delivery: DataLicenceDeliverySchema,
    cadence: DataFeedCadenceSchema.nullable(),
  })
  .strict()
  .refine((request) => (request.delivery === 'feed') === (request.cadence !== null), {
    message: 'a feed has a cadence and an export has none',
    path: ['cadence'],
  });
export type DataLicenceRequest = z.infer<typeof DataLicenceRequestSchema>;

/** Longest a licence may run: three years. */
export const DATA_LICENCE_MAX_DAYS = 3 * 366;

/**
 * The terms JEIGER offers. The price is what the licensee agrees to pay —
 * collected by TASK-106j — and the terms text is the permitted use.
 */
export const DataLicenceOfferSchema = z
  .object({
    delivery: DataLicenceDeliverySchema,
    cadence: DataFeedCadenceSchema.nullable(),
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    priceMinor: MinorUnitsSchema.min(0),
    currency: CurrencyCodeSchema,
    terms: z.string().trim().min(10).max(10_000),
  })
  .strict()
  .superRefine((offer, context) => {
    if ((offer.delivery === 'feed') !== (offer.cadence !== null)) {
      context.addIssue({
        code: 'custom',
        message: 'a feed has a cadence and an export has none',
        path: ['cadence'],
      });
    }
    const span = Date.parse(offer.endsAt) - Date.parse(offer.startsAt);
    if (!(span > 0)) {
      context.addIssue({
        code: 'custom',
        message: 'a licence ends after it starts',
        path: ['endsAt'],
      });
    } else if (span > DATA_LICENCE_MAX_DAYS * 86_400_000) {
      context.addIssue({
        code: 'custom',
        message: `a licence runs at most ${DATA_LICENCE_MAX_DAYS} days`,
        path: ['endsAt'],
      });
    }
  });
export type DataLicenceOffer = z.infer<typeof DataLicenceOfferSchema>;

/** A decision with a reason the licensee is shown: declining, terminating. */
export const DataLicenceDecisionSchema = z
  .object({ note: z.string().trim().min(1).max(2000) })
  .strict();
export type DataLicenceDecision = z.infer<typeof DataLicenceDecisionSchema>;

/** The acts a licensee may take on a licence in this status (accept, withdraw), in that order. */
export function dataLicenceLicenseeMoves(status: DataLicenceStatus): ('accept' | 'withdraw')[] {
  return (['accept', 'withdraw'] as const).filter(
    (action) => dataLicenceTransition(status, action) !== null,
  );
}

/**
 * The acts an administrator may take on a licence in this status (offer,
 * decline, terminate), in that order — the machine filtered to
 * {@link DATA_LICENCE_ACTORS}' `admin` (TASK-106m, the console's twin of
 * {@link dataLicenceLicenseeMoves}).
 */
export function dataLicenceAdminMoves(
  status: DataLicenceStatus,
): ('offer' | 'decline' | 'terminate')[] {
  return (['offer', 'decline', 'terminate'] as const).filter(
    (action) =>
      DATA_LICENCE_ACTORS[action] === 'admin' && dataLicenceTransition(status, action) !== null,
  );
}

/**
 * Data licensing's refusals, as the module answers them in `reason`
 * (TASK-106d; moved here at TASK-106r so the dashboard words every one).
 * `not_found` reaches the wire as 404, `invalid` as 400, `switched_off` as
 * `can()`'s `flag` (403), `not_configured` and `source_unavailable` as 503,
 * and every other reason as a 409 carrying it.
 */
export const DATA_LICENSING_REJECTIONS = [
  'not_found',
  'invalid',
  'invalid_transition',
  'switched_off',
  /** `data_licensing.k_min` has never been written: nothing can be released. */
  'not_configured',
  /** The dataset's source is not registered in this process, or no longer has its columns. */
  'source_unavailable',
  /** Only a draft dataset is edited; only a published one is requested or offered. */
  'not_published',
  /** A dataset key already taken. */
  'duplicate_key',
  /** The business already holds an open licence for this dataset. */
  'already_licensed',
  /** A release asked for outside the licence's dates, or of a licence that is not active. */
  'not_in_force',
  /** A release would hold more rows than one may. */
  'too_large',
  /** TASK-106j: an invoice of this licence failed; nothing is delivered until it is paid. */
  'past_due',
  /** TASK-106j: this period's invoice is still being charged; ask again shortly. */
  'payment_pending',
  /** TASK-106j: a priced licence needs a saved card to be accepted, or to be paid by. */
  'no_payment_method',
  /** TASK-106j: only a failed invoice is paid by hand. */
  'not_payable',
  /** TASK-106j: the payer's payments are frozen. */
  'payments_frozen',
  /** TASK-106j: the card named is not one of the payer's own. */
  'unknown_method',
  /** TASK-106j: card payments are not configured on this install. */
  'payments_unavailable',
] as const;
export type DataLicensingRejection = (typeof DATA_LICENSING_REJECTIONS)[number];

/** Is a licence in force at `at`: active, and `startsAt ≤ at < endsAt`. */
export function dataLicenceInForce(
  licence: { status: DataLicenceStatus; startsAt: Date | null; endsAt: Date | null },
  at: Date,
): boolean {
  return (
    licence.status === 'active' &&
    licence.startsAt !== null &&
    licence.endsAt !== null &&
    licence.startsAt.getTime() <= at.getTime() &&
    at.getTime() < licence.endsAt.getTime()
  );
}

export const DataLicenceSchema = z
  .object({
    id: IdSchema,
    datasetId: IdSchema,
    datasetTitle: z.string(),
    businessId: IdSchema,
    status: DataLicenceStatusSchema,
    purpose: z.string(),
    delivery: DataLicenceDeliverySchema,
    cadence: DataFeedCadenceSchema.nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    priceMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema.nullable(),
    terms: z.string().nullable(),
    decisionNote: z.string().nullable(),
    requestedAt: IsoDateTimeSchema,
    offeredAt: IsoDateTimeSchema.nullable(),
    acceptedAt: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
    /** Whether a release can be asked for now. */
    inForce: z.boolean(),
    /** TASK-106j: `past_due` while an invoice of it has failed; nothing is delivered then. */
    billingStatus: DataLicenceBillingStatusSchema,
  })
  .strict();
export type DataLicence = z.infer<typeof DataLicenceSchema>;

/** The console's licence: who asked, offered, accepted, decided and pays. */
export const AdminDataLicenceSchema = DataLicenceSchema.extend({
  /** TASK-106j: whose saved card the next invoice is charged to. */
  payerUserId: IdSchema.nullable(),
  requestedBy: IdSchema.nullable(),
  offeredBy: IdSchema.nullable(),
  acceptedBy: IdSchema.nullable(),
  decidedBy: IdSchema.nullable(),
}).strict();
export type AdminDataLicence = z.infer<typeof AdminDataLicenceSchema>;

export const DataLicenceListSchema = z
  .object({ items: z.array(DataLicenceSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type DataLicenceList = z.infer<typeof DataLicenceListSchema>;

export const AdminDataLicenceListSchema = z
  .object({ items: z.array(AdminDataLicenceSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AdminDataLicenceList = z.infer<typeof AdminDataLicenceListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Delivery
 * ---------------------------------------------------------------------------
 */

/** An export's one release. */
export const DATA_EXPORT_PERIOD = 'export';

/** `2026-10`, `2026-W40`, or `export`. */
export const DataReleasePeriodSchema = z
  .string()
  .regex(/^(?:export|\d{4}-(?:0[1-9]|1[0-2])|\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3]))$/u);

/**
 * The period a release asked for at `at` is made for. A feed's release is
 * made **once per period**, the first time it is asked for in it; an export's
 * once. Weeks are ISO 8601 weeks (Monday first, the week holding the year's
 * first Thursday is week 1), months are UTC calendar months.
 */
export function dataReleasePeriodOf(
  delivery: DataLicenceDelivery,
  cadence: DataFeedCadence | null,
  at: Date,
): string {
  if (delivery === 'export') return DATA_EXPORT_PERIOD;
  if (cadence === 'monthly') {
    return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const { year, week } = isoWeekOf(at);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The ISO 8601 week-numbering year and week of a UTC instant. */
export function isoWeekOf(at: Date): { year: number; week: number } {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  // Monday = 1 … Sunday = 7; move to the Thursday of this week.
  const weekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay();
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const year = day.getUTCFullYear();
  const firstDay = Date.UTC(year, 0, 1);
  const week = Math.floor((day.getTime() - firstDay) / 86_400_000 / 7) + 1;
  return { year, week };
}

/** The formats a release downloads in. */
export const DATA_RELEASE_FORMATS = ['json', 'csv'] as const;
export const DataReleaseFormatSchema = z.enum(DATA_RELEASE_FORMATS);
export type DataReleaseFormat = z.infer<typeof DataReleaseFormatSchema>;

/** One release: what was made, under which rules — never its rows. */
export const DataReleaseSchema = z
  .object({
    id: IdSchema,
    licenceId: IdSchema,
    datasetId: IdSchema,
    period: DataReleasePeriodSchema,
    k: z.int(),
    basis: DataLicensingConsentBasisSchema,
    rowCount: z.int().nonnegative(),
    suppressedCells: z.int().nonnegative(),
    /** SHA-256 of the canonical JSON of `columns` and `rows`, hex. */
    checksum: z.string().regex(/^[0-9a-f]{64}$/u),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type DataRelease = z.infer<typeof DataReleaseSchema>;

export const DataReleaseListSchema = z
  .object({ items: z.array(DataReleaseSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type DataReleaseList = z.infer<typeof DataReleaseListSchema>;

/** `GET …/releases/:id?format=json` — the release and its table. */
export const DataReleaseContentSchema = z
  .object({
    release: DataReleaseSchema,
    columns: z.array(DataReleaseColumnSchema),
    rows: z.array(z.array(DataReleaseCellSchema)),
  })
  .strict();
export type DataReleaseContent = z.infer<typeof DataReleaseContentSchema>;

/** The canonical text a release's checksum is taken over. */
export function dataReleaseCanonical(table: {
  columns: readonly DataReleaseColumn[];
  rows: readonly (readonly DataReleaseCell[])[];
}): string {
  return JSON.stringify({
    columns: table.columns.map((column) => ({ name: column.name, role: column.role })),
    rows: table.rows,
  });
}

/** One CSV field: quoted when it must be, and inert to a spreadsheet. */
function csvField(value: DataReleaseCell | string): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@]/u.test(text)) text = `'${text}`;
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * A release as CSV (RFC 4180): a header of column names, then one line per
 * row; an empty field is `null`. A field starting with `=`, `+`, `-` or `@` is
 * prefixed with `'` so a spreadsheet does not run it as a formula.
 */
export function dataReleaseCsv(table: {
  columns: readonly DataReleaseColumn[];
  rows: readonly (readonly DataReleaseCell[])[];
}): string {
  const lines = [
    table.columns.map((column) => csvField(column.name)).join(','),
    ...table.rows.map((row) => row.map(csvField).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

/** One download of a release: the audit a licensee's access leaves. */
export const DataReleaseDownloadSchema = z
  .object({
    id: IdSchema,
    releaseId: IdSchema,
    licenceId: IdSchema,
    /** `null` once the account is erased. */
    userId: IdSchema.nullable(),
    format: DataReleaseFormatSchema,
    downloadedAt: IsoDateTimeSchema,
  })
  .strict();
export type DataReleaseDownload = z.infer<typeof DataReleaseDownloadSchema>;

export const DataReleaseDownloadListSchema = z
  .object({ items: z.array(DataReleaseDownloadSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type DataReleaseDownloadList = z.infer<typeof DataReleaseDownloadListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Billing (TASK-106j · ADR-168)
 * ---------------------------------------------------------------------------
 */

/**
 * `pending` until charged, then `paid` or `failed`; `nothing_due` when the
 * agreed price is zero (an invoice is still written, so a free period is
 * decided once and delivery can tell it was).
 */
export const DATA_LICENCE_INVOICE_STATUSES = ['pending', 'paid', 'failed', 'nothing_due'] as const;
export const DataLicenceInvoiceStatusSchema = z.enum(DATA_LICENCE_INVOICE_STATUSES);
export type DataLicenceInvoiceStatus = z.infer<typeof DataLicenceInvoiceStatusSchema>;

/** Does an invoice in this status let its period's release be delivered? */
export function dataLicenceInvoiceSettled(status: DataLicenceInvoiceStatus): boolean {
  return status === 'paid' || status === 'nothing_due';
}

/** Only a failed invoice is paid by hand — the way out of `past_due`. */
export function dataLicenceInvoicePayable(status: DataLicenceInvoiceStatus): boolean {
  return status === 'failed';
}

const DAY_MS = 86_400_000;

/**
 * When a delivery period begins, and when the next one does. `null` for
 * `export`, whose one period is the whole term. Weeks are ISO weeks (from
 * Monday 00:00 UTC), months UTC calendar months — {@link dataReleasePeriodOf}'s.
 */
export function dataReleasePeriodBounds(period: string): { start: Date; end: Date } | null {
  if (period === DATA_EXPORT_PERIOD) return null;
  const week = /^(\d{4})-W(\d{2})$/u.exec(period);
  if (week !== null) {
    const year = Number(week[1]);
    // ISO week 1 holds 4 January; its Monday is week 1's first day.
    const fourth = Date.UTC(year, 0, 4);
    const mondayOfWeekOne = fourth - ((new Date(fourth).getUTCDay() + 6) % 7) * DAY_MS;
    const start = mondayOfWeekOne + (Number(week[2]) - 1) * 7 * DAY_MS;
    return { start: new Date(start), end: new Date(start + 7 * DAY_MS) };
  }
  const month = /^(\d{4})-(\d{2})$/u.exec(period);
  if (month === null) throw new RangeError(`not a delivery period: ${period}`);
  const year = Number(month[1]);
  const index = Number(month[2]) - 1;
  return {
    start: new Date(Date.UTC(year, index, 1)),
    end: new Date(Date.UTC(year, index + 1, 1)),
  };
}

/**
 * Every period a licence owes its price for, as far as `until` (TASK-106j ·
 * ADR-168 §1), in order:
 *
 * - an **export** owes once — its one period — as soon as its term has begun;
 * - a **feed** owes the full price for **every period its term touches**,
 *   from the one holding `startsAt` to the one holding the instant before
 *   `endsAt`, each as soon as the term's share of it has begun. Nothing is
 *   prorated: a feed starting on the 20th pays that month whole (the partner
 *   membership's rule, PRD §12 q1161).
 *
 * `endsAt` is where the licence actually stopped: the term's end, or an
 * earlier termination's instant — a period that begins at or after it owes
 * nothing.
 */
export function dataLicenceBillingPeriods(
  licence: {
    readonly delivery: DataLicenceDelivery;
    readonly cadence: DataFeedCadence | null;
    readonly startsAt: Date;
    readonly endsAt: Date;
  },
  until: Date,
): string[] {
  const start = licence.startsAt.getTime();
  const end = licence.endsAt.getTime();
  if (!(start < end) || until.getTime() < start) return [];
  if (licence.delivery === 'export') return [DATA_EXPORT_PERIOD];
  const periods: string[] = [];
  let at = start;
  while (at < end && at <= until.getTime()) {
    const period = dataReleasePeriodOf('feed', licence.cadence, new Date(at));
    periods.push(period);
    const bounds = dataReleasePeriodBounds(period);
    if (bounds === null) break;
    at = bounds.end.getTime();
  }
  return periods;
}

/**
 * One period's invoice from the agreed price (ADR-168 §1): the whole price,
 * charged; a price of zero is `nothing_due` and never a charge. The same
 * equation is a CHECK on `data_licence_invoices`.
 */
export function dataLicenceInvoiceTermsOf(priceMinor: number): {
  amountMinor: number;
  status: 'pending' | 'nothing_due';
} {
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) {
    throw new RangeError(`a licence price is a non-negative integer, not ${String(priceMinor)}`);
  }
  return { amountMinor: priceMinor, status: priceMinor > 0 ? 'pending' : 'nothing_due' };
}

export const DataLicenceInvoiceSchema = z
  .object({
    id: IdSchema,
    licenceId: IdSchema,
    businessId: IdSchema,
    /** `export`, `2026-10` or `2026-W40`: the period the fee is for. */
    period: DataReleasePeriodSchema,
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema.min(0),
    status: DataLicenceInvoiceStatusSchema,
    attempts: z.int().min(0),
    lastError: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    paidAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type DataLicenceInvoice = z.infer<typeof DataLicenceInvoiceSchema>;

/** The console's invoice: who it was charged to and the ledger row in flight. */
export const AdminDataLicenceInvoiceSchema = DataLicenceInvoiceSchema.extend({
  payerUserId: IdSchema.nullable(),
  transactionId: IdSchema.nullable(),
}).strict();
export type AdminDataLicenceInvoice = z.infer<typeof AdminDataLicenceInvoiceSchema>;

export const DataLicenceInvoiceListSchema = z
  .object({ items: z.array(DataLicenceInvoiceSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type DataLicenceInvoiceList = z.infer<typeof DataLicenceInvoiceListSchema>;

export const AdminDataLicenceInvoiceListSchema = z
  .object({ items: z.array(AdminDataLicenceInvoiceSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AdminDataLicenceInvoiceList = z.infer<typeof AdminDataLicenceInvoiceListSchema>;

/** Paying a failed invoice by hand: one of the caller's own saved cards, or the client confirms. */
export const DataLicenceInvoicePaySchema = z
  .object({ paymentMethodId: IdSchema.optional() })
  .strict();
export type DataLicenceInvoicePay = z.infer<typeof DataLicenceInvoicePaySchema>;

export const DataLicenceInvoicePaymentSchema = z
  .object({
    invoiceId: IdSchema,
    transactionId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'cancelled']),
    clientSecret: z.string().nullable(),
  })
  .strict();
export type DataLicenceInvoicePayment = z.infer<typeof DataLicenceInvoicePaymentSchema>;
