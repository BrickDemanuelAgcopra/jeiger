/**
 * Businesses ▸ Products ▸ Permits — the pure vocabulary (TASK-295 · `BIZ-12`
 * D, PDD §8.15 D).
 *
 * Not behind `server-only`: the page, the decision form, the action and the
 * unit test all read it. Every value read off the address bar is narrowed to a
 * closed list here, so a hand-edited query is "no filter" rather than a request
 * the API refuses.
 *
 * ## A sub-page of Products, not a §40 node
 *
 * §40's Businesses section names six children and `nav.test.ts` holds the nav
 * to them, so the queue lives under the Products node whose permissions it
 * shares (`permission.business.read` to read, `permission.business.verify` to
 * decide — the keys `/admin/permits` asks), linked from that page.
 */

import {
  PERMIT_KIND_INFO,
  PERMIT_KINDS,
  PERMIT_STATUSES,
  PermitDecisionSchema,
  type PermitDecision,
  type PermitKind,
  type PermitLevel,
  type PermitStatus,
} from '@jeiger/contracts';

export const PRODUCTS_PATH = '/businesses/products';
export const PERMITS_PATH = '/businesses/products/permits';

/** The queue opens on what a reviewer works. */
export const DEFAULT_PERMIT_STATUS: PermitStatus = 'reviewing';

/** How many rows a page shows; the API's own ceiling is 100. */
export const PERMIT_PAGE_SIZE = 25;

export function permitStatusOf(value: string | undefined): PermitStatus {
  return PERMIT_STATUSES.find((status) => status === value) ?? DEFAULT_PERMIT_STATUS;
}

export function permitKindOf(value: string | undefined): PermitKind | undefined {
  return PERMIT_KINDS.find((kind) => kind === value);
}

export function permitOffsetOf(value: string | undefined): number {
  if (value === undefined || !/^\d+$/u.test(value)) return 0;
  return Number(value);
}

/** "FDA CPR", or the key for a kind this build does not know. */
export function permitKindLabel(kind: string): string {
  return (PERMIT_KIND_INFO as Partial<Record<string, { label: string }>>)[kind]?.label ?? kind;
}

export const PERMIT_LEVEL_LABELS: Readonly<Record<PermitLevel, string>> = {
  business: 'Seller permit',
  product: 'Product certification',
};

export const PERMIT_STATUS_TONES: Readonly<
  Record<PermitStatus, 'neutral' | 'success' | 'warning' | 'danger'>
> = {
  reviewing: 'warning',
  approved: 'success',
  rejected: 'danger',
  cancelled: 'neutral',
};

/** Only a permit under review is decided; anything else is drawn without buttons. */
export function permitDecidable(status: PermitStatus): boolean {
  return status === 'reviewing';
}

/** The outcomes a decision lands on, read back through this closed list. */
export const PERMIT_DECISION_OUTCOMES = ['approved', 'rejected', 'already'] as const;
export type PermitDecisionOutcome = (typeof PERMIT_DECISION_OUTCOMES)[number];

export function permitDecidedOf(value: string | undefined): PermitDecisionOutcome | undefined {
  return PERMIT_DECISION_OUTCOMES.find((outcome) => outcome === value);
}

export const PERMIT_DECISION_TEXT: Readonly<Record<PermitDecisionOutcome, string>> = {
  approved: 'Approved. The business was told, and products needing it can now be published.',
  rejected: 'Rejected. The business was told why and can file it again.',
  already: 'That permit was already decided or withdrawn — the list shows where it stands now.',
};

/** Where a decision lands: the same filters, with the outcome. */
export function permitsHref(filters: {
  readonly status?: PermitStatus | undefined;
  readonly kind?: PermitKind | undefined;
  readonly decided?: PermitDecisionOutcome | undefined;
}): string {
  const search = new URLSearchParams();
  if (filters.status !== undefined) search.set('status', filters.status);
  if (filters.kind !== undefined) search.set('kind', filters.kind);
  if (filters.decided !== undefined) search.set('decided', filters.decided);
  const text = search.toString();
  return text.length === 0 ? PERMITS_PATH : `${PERMITS_PATH}?${text}`;
}

export const PERMIT_NOTE_REQUIRED = 'Say why the permit is rejected — the business reads it.';

/**
 * The decision a form sent, judged by the contracts' own rule, or the sentence
 * to show under the note box.
 */
export function permitDecisionOf(
  form: FormData,
): { ok: true; decision: PermitDecision } | { ok: false; message: string } {
  const status = form.get('status');
  const rawNote = form.get('note');
  const note =
    typeof rawNote === 'string' && rawNote.trim().length > 0 ? rawNote.trim() : undefined;
  const parsed = PermitDecisionSchema.safeParse({
    status,
    ...(note === undefined ? {} : { note }),
  });
  if (parsed.success) return { ok: true, decision: parsed.data };
  if (status === 'rejected' && note === undefined)
    return { ok: false, message: PERMIT_NOTE_REQUIRED };
  return {
    ok: false,
    message: 'That decision could not be read. Approve, or reject with a reason.',
  };
}

export function permitLevelOf(value: FormDataEntryValue | null): PermitLevel | undefined {
  return value === 'business' || value === 'product' ? value : undefined;
}
