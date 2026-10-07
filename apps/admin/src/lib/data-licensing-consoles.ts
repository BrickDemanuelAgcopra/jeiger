/**
 * Monetization ▸ Data Licensing — the console's pure vocabulary (TASK-106m ·
 * `MON-3`; feature map §39 "Data licensing", §40; ADR-165).
 *
 * Every control is derived from the contracts' own tables, so a button exists
 * only where the service would accept it:
 *
 * - a dataset's publish/retire from `datasetTransition`; its edit only while
 *   a draft (the service's `not_published`);
 * - a licence's offer/decline/terminate from `dataLicenceAdminMoves` (the
 *   machine filtered to the administrator's acts), offer also waiting on the
 *   dataset being published (the service's second precondition,
 *   `not_published`), which `offerWaits` says;
 * - which moves need a note, read from `DataLicenceDecisionSchema` (both do).
 *
 * `test/unit/data-licensing-consoles.test.ts` sweeps each against its
 * catalogue in both directions.
 *
 * Pure: no `server-only`, so the test and the Client Components import it.
 */

import {
  DATASET_ACTIONS,
  DATASET_STATUSES,
  DATA_LICENCE_INVOICE_STATUSES,
  DATA_LICENCE_STATUSES,
  IdSchema,
  dataLicenceAdminMoves,
  datasetTransition,
  type DataLicenceBillingStatus,
  type DataLicenceInvoiceStatus,
  type DataLicenceStatus,
  type DataLicensingConsentBasis,
  type DatasetAction,
  type DatasetSource,
  type DatasetStatus,
} from '@jeiger/contracts';

/* -------------------------------------------------------------------- paths */

export const DATA_LICENSING_PATH = '/monetization/data-licensing';
export const LICENCES_PATH = `${DATA_LICENSING_PATH}/licences`;
/** TASK-106t: every licence's invoices, by status (`GET /admin/data-licence-invoices`). */
export const INVOICES_PATH = `${DATA_LICENSING_PATH}/invoices`;

export function datasetPath(id: string): string {
  return `${DATA_LICENSING_PATH}/datasets/${encodeURIComponent(id)}`;
}

export function licencePath(id: string): string {
  return `${LICENCES_PATH}/${encodeURIComponent(id)}`;
}

/** The two rows that decide what any release may hold, homed on this console. */
export const DATA_LICENSING_CONSOLE = {
  keys: ['data_licensing.k_min', 'data_licensing.consent_basis'],
} as const;

/* ----------------------------------------------------------------- datasets */

export const DATASET_ACTION_LABELS: Readonly<
  Record<DatasetAction, { readonly label: string; readonly effect: string }>
> = {
  publish: {
    label: 'Publish',
    effect:
      'Businesses can request it. Its definition is frozen from now on, because licences are agreed on it.',
  },
  retire: {
    label: 'Retire',
    effect: 'No new request or offer. Licences already active keep receiving releases.',
  },
};

export const DATASET_STATUS_TONES: Readonly<
  Record<DatasetStatus, 'success' | 'warning' | 'neutral'>
> = { draft: 'warning', published: 'success', retired: 'neutral' };

export function datasetActionsFor(status: DatasetStatus): readonly DatasetAction[] {
  return DATASET_ACTIONS.filter((action) => datasetTransition(status, action) !== null);
}

/** Only a draft is rewritten (`DatasetsService.update`'s `not_published`). */
export function datasetEditable(status: DatasetStatus): boolean {
  return status === 'draft';
}

/** A source's columns by role, in its own order. */
export function sourceColumns(source: Pick<DatasetSource, 'columns'>): {
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
} {
  return {
    dimensions: source.columns.filter((c) => c.role === 'dimension').map((c) => c.name),
    measures: source.columns.filter((c) => c.role === 'measure').map((c) => c.name),
  };
}

/* ----------------------------------------------------------------- licences */

export type AdminLicenceMove = ReturnType<typeof dataLicenceAdminMoves>[number];

export const LICENCE_MOVE_LABELS: Readonly<
  Record<AdminLicenceMove, { readonly label: string; readonly effect: string }>
> = {
  offer: {
    label: 'Offer terms',
    effect: 'The business may accept them; an offer not yet accepted can be replaced.',
  },
  decline: {
    label: 'Decline',
    effect: 'Ends the request or withdraws the offer. The business reads the note.',
  },
  terminate: {
    label: 'Terminate',
    effect: 'Ends an active licence now: no further release is made. The business reads the note.',
  },
};

export const LICENCE_STATUS_TONES: Readonly<
  Record<DataLicenceStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  requested: 'warning',
  offered: 'warning',
  active: 'success',
  declined: 'neutral',
  withdrawn: 'neutral',
  expired: 'neutral',
  terminated: 'danger',
};

/* ----------------------------------------------------------------- invoices */

export const INVOICE_STATUS_TONES: Readonly<
  Record<DataLicenceInvoiceStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  pending: 'warning',
  paid: 'success',
  failed: 'danger',
  nothing_due: 'neutral',
};

/** What each invoice status means, for the filter and the licence page (ADR-168). */
export const INVOICE_STATUS_TEXT: Readonly<Record<DataLicenceInvoiceStatus, string>> = {
  pending: 'Raised and being charged to the payer’s saved card.',
  paid: 'The money arrived; this period’s release can be made.',
  failed:
    'Declined, no card or no payer: the licence is past due and nothing is released until the business pays it by hand.',
  nothing_due: 'The agreed price is zero: decided once, never charged.',
};

export const BILLING_STATUS_TONES: Readonly<
  Record<DataLicenceBillingStatus, 'success' | 'danger'>
> = { current: 'success', past_due: 'danger' };

/**
 * The moves to draw for one licence. The machine allows an offer from
 * `requested` and `offered`, but the service refuses it (`not_published`)
 * unless the dataset is published **now**, so it is drawn only then and
 * `offerWaits` says why it is missing.
 */
export function licenceMovesToDraw(
  status: DataLicenceStatus,
  datasetStatus: DatasetStatus | null,
): { readonly moves: readonly AdminLicenceMove[]; readonly offerWaits: boolean } {
  const allowed = dataLicenceAdminMoves(status);
  if (!allowed.includes('offer') || datasetStatus === 'published') {
    return { moves: allowed, offerWaits: false };
  }
  return { moves: allowed.filter((move) => move !== 'offer'), offerWaits: true };
}

/* -------------------------------------------------------------- the rules */

/** What `data_licensing.k_min` means in words, written or not. */
export function kMinText(value: unknown): string {
  return typeof value === 'number'
    ? `Every released cell holds at least ${value} distinct people; a dataset may ask for more, never fewer.`
    : 'Not written: no dataset can be previewed or released until it is (PRD §12 q1116).';
}

export const CONSENT_BASIS_TEXT: Readonly<Record<DataLicensingConsentBasis, string>> = {
  opt_in: 'Only people who said yes are counted. Somebody who never answered is left out.',
  opt_out: 'Everybody is counted until they say no. Somebody who never answered is counted.',
};

/* ----------------------------------------------------------------- outcomes */

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const DATA_LICENSING_OUTCOMES = {
  created: 'Created as a draft. Nobody can request it until it is published.',
  published: 'Published. Businesses can request it; its definition is frozen.',
  retired: 'Retired. Active licences keep receiving releases.',
  offered: 'Offered. The business may accept the terms.',
  declined: 'Declined. The business reads the note.',
  terminated: 'Terminated. No further release will be made.',
} as const;
export type DataLicensingOutcome = keyof typeof DATA_LICENSING_OUTCOMES;

export const OUTCOME_OF_DATASET_ACTION: Readonly<Record<DatasetAction, DataLicensingOutcome>> = {
  publish: 'published',
  retire: 'retired',
};

export const OUTCOME_OF_LICENCE_MOVE: Readonly<Record<AdminLicenceMove, DataLicensingOutcome>> = {
  offer: 'offered',
  decline: 'declined',
  terminate: 'terminated',
};

export function dataLicensingOutcomeOf(value: unknown): DataLicensingOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(DATA_LICENSING_OUTCOMES, value)
    ? (value as DataLicensingOutcome)
    : undefined;
}

/* ------------------------------------------------------------- list filters */

type Params = Readonly<Record<string, string | string[] | undefined>>;

function one(params: Params, name: string): string | undefined {
  const raw = params[name];
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text.length === 0 ? undefined : text;
}

function idParam(params: Params, name: string): string | undefined {
  const value = one(params, name);
  return value !== undefined && IdSchema.safeParse(value).success ? value : undefined;
}

function member<T extends string>(list: readonly T[], value: string | undefined): T | undefined {
  return list.find((entry) => entry === value);
}

export function datasetFilterOf(params: Params): {
  readonly status?: DatasetStatus;
  readonly after?: string;
} {
  const status = member(DATASET_STATUSES, one(params, 'status'));
  const after = idParam(params, 'after');
  return {
    ...(status === undefined ? {} : { status }),
    ...(after === undefined ? {} : { after }),
  };
}

export function licenceFilterOf(params: Params): {
  readonly status?: DataLicenceStatus;
  readonly datasetId?: string;
  readonly businessId?: string;
  readonly after?: string;
} {
  const status = member(DATA_LICENCE_STATUSES, one(params, 'status'));
  const datasetId = idParam(params, 'datasetId');
  const businessId = idParam(params, 'businessId');
  const after = idParam(params, 'after');
  return {
    ...(status === undefined ? {} : { status }),
    ...(datasetId === undefined ? {} : { datasetId }),
    ...(businessId === undefined ? {} : { businessId }),
    ...(after === undefined ? {} : { after }),
  };
}

export function invoiceFilterOf(params: Params): {
  readonly status?: DataLicenceInvoiceStatus;
  readonly licenceId?: string;
  readonly businessId?: string;
  readonly after?: string;
} {
  const status = member(DATA_LICENCE_INVOICE_STATUSES, one(params, 'status'));
  const licenceId = idParam(params, 'licenceId');
  const businessId = idParam(params, 'businessId');
  const after = idParam(params, 'after');
  return {
    ...(status === undefined ? {} : { status }),
    ...(licenceId === undefined ? {} : { licenceId }),
    ...(businessId === undefined ? {} : { businessId }),
    ...(after === undefined ? {} : { after }),
  };
}

/** The id filters a person typed that were not ids — said, never silently ignored. */
export function droppedIds(params: Params, names: readonly string[]): readonly string[] {
  return names.filter(
    (name) => one(params, name) !== undefined && idParam(params, name) === undefined,
  );
}
