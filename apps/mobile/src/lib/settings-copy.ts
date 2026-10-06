/**
 * The words of three Settings screens the phone gained at TASK-094i — the
 * wallet (`PAY-2`), help and support (feature map §39) and organizer
 * verification (`VER-2`) — in the web's English (`apps/web/messages/en.json`
 * `wallet.*`, `settings.support.*`, `settings.organizerVerification.*`). The
 * phone has no message catalogue (PRD §12 q853), so these are its sentences;
 * every catalogue value has one, which the unit test holds to the contracts.
 */

import type {
  ConsumableKind,
  DataLicensingConsentState,
  OrganizerVerificationStanding,
  SupportRequest,
  WalletAllowanceSummary,
  WalletLedgerReason,
  WalletLotSource,
} from '@jeiger/contracts';

export const KIND_WORDS: Record<ConsumableKind, string> = {
  superswipe: 'SuperSwipes',
  spotlight: 'Spotlights',
  note: 'Notes',
};

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export const WALLET_COPY = {
  title: 'Wallet',
  intro:
    'Your SuperSwipes, Spotlights and Notes. Your plan’s weekly allowance is spent first, then the packs you bought, soonest to expire first.',
  unreadable: 'Your wallet cannot be shown right now.',
  balancesHeading: 'Your credits',
  historyHeading: 'History',
  historyEmpty: 'Nothing yet.',
  packsHeading: 'Buy a pack',
  noPacks: 'No packs are on sale in the app here.',
} as const;

export function balanceSentence(available: number, unlimited: boolean): string {
  return unlimited ? 'Unlimited' : `${available} to use`;
}

/** What the plan includes each week — never a bare zero (`walletAllowanceSummary`). */
export function allowanceSentence(summary: WalletAllowanceSummary): string {
  switch (summary.kind) {
    case 'none':
      return 'Your plan includes none each week.';
    case 'unlimited':
      return 'Your plan includes unlimited use.';
    case 'weekly':
      return summary.resetsAt === null
        ? `Your plan includes ${summary.count} a week.`
        : `Your plan includes ${summary.count} a week; the next allowance arrives ${when(summary.resetsAt)}.`;
  }
}

const LOT_SOURCE: Record<WalletLotSource, (count: number) => string> = {
  grant: (count) => `${count} from your plan`,
  purchase: (count) => `${count} bought`,
  adjustment: (count) => `${count} added by our team`,
};

export function lotSentence(lot: {
  readonly source: WalletLotSource;
  readonly remaining: number;
  readonly expiresAt: string | null;
}): string {
  const expiry = lot.expiresAt === null ? 'never expire' : `expire ${when(lot.expiresAt)}`;
  return `${LOT_SOURCE[lot.source](lot.remaining)}, ${expiry}`;
}

const LEDGER_REASON: Record<WalletLedgerReason, (kind: string) => string> = {
  grant: (kind) => `Weekly allowance: ${kind}`,
  purchase: (kind) => `Bought ${kind}`,
  adjustment: (kind) => `Added by our team: ${kind}`,
  spend: (kind) => `Used ${kind}`,
  release: (kind) => `Returned ${kind}`,
  expire: (kind) => `Expired ${kind}`,
  revoke: (kind) => `Refunded purchase: ${kind}`,
};

export function ledgerSentence(entry: {
  readonly reason: WalletLedgerReason;
  readonly kind: ConsumableKind;
  readonly delta: number;
  readonly balanceAfter: number;
  readonly createdAt: string;
}): string {
  const change = entry.delta > 0 ? `+${entry.delta}` : String(entry.delta);
  return `${LEDGER_REASON[entry.reason](KIND_WORDS[entry.kind])} · ${change} · balance ${entry.balanceAfter} · ${when(entry.createdAt)}`;
}

export const SUPPORT_COPY = {
  title: 'Help and support',
  newHeading: 'Ask for help',
  intro:
    'Tell us what’s wrong. If your plan includes priority support, your request goes ahead of the queue.',
  subject: 'Subject',
  body: 'What happened?',
  submit: 'Send request',
  filed: 'Sent. We’ll get back to you.',
  closed:
    'We aren’t taking new requests here right now. Anything you’ve already sent is still being looked at.',
  refusedFlag: 'We aren’t taking new requests here right now. Nothing was sent.',
  refusedTooMany:
    'You already have as many open requests as we can take. Nothing was sent — we’ll answer the ones you have first.',
  failed: 'Your request could not be sent.',
  listHeading: 'Your requests',
  none: 'You haven’t asked for help yet.',
  unreadable: 'Your requests could not be loaded just now.',
  priority: 'Priority',
  howWeAnswer: 'We answer by email or in your messages, not on this screen.',
} as const;

export const SUPPORT_STATUS_WORDS: Record<SupportRequest['status'], string> = {
  open: 'Waiting',
  in_progress: 'Being looked at',
  closed: 'Closed',
};

/**
 * The refusal a filing names by its reason (the API's 403 `flag`, 409
 * `too_many_open`), or `null` when the API's own message should show — the
 * web form's same branch, on the reason rather than the wording.
 */
export function supportRefusalSentence(code: string): string | null {
  if (code === 'flag') return SUPPORT_COPY.refusedFlag;
  if (code === 'too_many_open') return SUPPORT_COPY.refusedTooMany;
  return null;
}

/** "Sent …", plus the queue's promised answer when one is configured and the request is open. */
export function supportTimesSentence(request: SupportRequest): string {
  const sent = `Sent ${when(request.createdAt)}`;
  return request.dueAt === null || request.status === 'closed'
    ? sent
    : `${sent} · we aim to answer by ${when(request.dueAt)}`;
}

export const ORGANIZER_COPY = {
  title: 'Organizer verification',
  intro:
    'Send us a document that shows who you are as an organizer — a registration certificate, a charity number or an ID. A person on our team reviews it.',
  unreadable: 'Your organizer verification cannot be shown right now.',
  submitted: 'Thank you — your documents are waiting for review.',
  standingHeading: 'Where you stand',
  formHeading: 'Ask to be verified',
  formAgain: 'Send a new request',
  explain:
    'Photos of your documents only. They are private: only you and the reviewer can see them.',
  pending: 'You can send a new request once this one has been decided.',
  reference: 'Registration or charity number (optional)',
  expiresOn: 'Document expiry date (optional, YYYY-MM-DD)',
  expiresOnHint: 'Your badge ends when the document does.',
  badDate: 'Write the date as YYYY-MM-DD, or leave it empty.',
  pick: 'Photograph at least one document.',
  submit: 'Send for review',
  historyHeading: 'Your requests',
  note: 'Reviewer’s note:',
  entry: 'Organizer verification',
} as const;

export function standingSentence(standing: OrganizerVerificationStanding): string {
  switch (standing.state) {
    case 'none':
      return 'You have not asked to be verified yet.';
    case 'pending':
      return 'Your request is waiting for review.';
    case 'approved':
      return standing.latest.expiresAt === null
        ? 'You are a verified organizer.'
        : `You are a verified organizer. Valid until ${day(standing.latest.expiresAt)}.`;
    case 'rejected':
      return 'Your last request was not approved.';
    case 'expired':
      return 'Your verification has expired.';
  }
}

export const ORGANIZER_STATUS_WORDS: Record<
  'pending' | 'approved' | 'rejected' | 'expired',
  string
> = {
  pending: 'Waiting for review',
  approved: 'Approved',
  rejected: 'Not approved',
  expired: 'Expired',
};

export function organizerRequestSentence(row: {
  readonly createdAt: string;
  readonly documentMediaIds: readonly string[];
  readonly decidedAt: string | null;
}): string {
  const count = row.documentMediaIds.length;
  const documents = count === 1 ? '1 document' : `${count} documents`;
  const decided = row.decidedAt === null ? '' : ` · decided ${day(row.decidedAt)}`;
  return `Sent ${day(row.createdAt)} · ${documents}${decided}`;
}

/**
 * The optional expiry field: empty is no expiry; a real calendar date is the
 * end of that day in UTC (the web's reading, P94b); anything else is `false`.
 * `Date` parses nearly anything (P90c), so the shape is checked first.
 */
export function expiryOf(value: string): string | null | false {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) return false;
  const instant = new Date(`${trimmed}T23:59:59.000Z`);
  if (Number.isNaN(instant.getTime())) return false;
  // `2026-02-31` rolls into March; a date that does not round-trip is not a date.
  return instant.toISOString().slice(0, 10) === trimmed ? instant.toISOString() : false;
}

/**
 * TASK-106h · the data licensing consent switch on Privacy, in the web's
 * English (`settings.dataLicensing.*`, TASK-106r). The sentence under the
 * switch is chosen by contracts' `dataLicensingConsentState`, the web's rule.
 */
export const DATA_LICENSING_COPY = {
  title: 'Anonymised data licensing',
  description:
    'JEIGER licenses counts to businesses, such as how many people reviewed a kind of place in a month. Each count covers a group of several people at the least, and never includes anything that names you. You decide whether your activity is counted.',
  label: 'Count my activity in anonymised datasets',
  unread: 'Your answer could not be read just now. Open this screen again to change it.',
  afterwards:
    'Changing your answer applies to releases made after it. A release already made names nobody, so it cannot be recalled.',
} as const;

export const DATA_LICENSING_STATE_WORDS = {
  said_yes: 'You said yes: your activity is counted in releases made from now on.',
  said_no: 'You said no: your activity is left out of every release made from now on.',
  silent_opt_in:
    'You have not answered, so your activity is not counted. It is only counted if you say yes.',
  silent_opt_out:
    'You have not answered, so your activity is counted. Turn this off to leave it out.',
} as const satisfies Record<DataLicensingConsentState, string>;
