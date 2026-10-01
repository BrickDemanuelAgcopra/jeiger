/**
 * An in-memory `ApiBillingStore` with the same conditional writes as the real
 * one (P91b): an insert that is once per `(application, month)`, an attempt
 * claimed only when the invoice is still in the state the caller saw, and a
 * finding recorded once per `(application, day, kind)`. The database's own
 * rules are proved against PostgreSQL in `public-api-billing.integration.test.ts`.
 */

import type { ApiBillingStatus, ApiUsageSignal } from '@jeiger/contracts';

import type {
  ApiSignalRow,
  NewApiInvoice,
} from '../../../../../src/modules/monetization/public-api/billing/api-billing.store.js';
import {
  ownerIds,
  ownerKey,
  ownsRow,
} from '../../../../../src/modules/monetization/public-api/public-api.owner.js';
import type {
  ApiAbuseDetectionRow,
  ApiBillingAccountRow,
  ApiInvoiceRow,
  ApiOwner,
  ApiOwnerIds,
  ApiUsageMonthlyRow,
} from '../../../../../src/modules/monetization/public-api/public-api.types.js';

const AT = new Date('2026-09-01T00:20:00.000Z');

export function monthRow(overrides: Partial<ApiUsageMonthlyRow> = {}): ApiUsageMonthlyRow {
  return {
    applicationId: '0a0a0a0a-0000-4000-8000-000000000001',
    month: '2026-08',
    apiPlanId: '0c0c0c0c-0000-4000-8000-000000000001',
    includedCalls: 1_000,
    calls: 1_004,
    overageCalls: 4,
    overageAmountMinor: 4,
    currency: 'USD',
    feeScheduleId: null,
    status: 'closed',
    computedAt: AT,
    closedAt: AT,
    ...overrides,
  };
}

export class FakeBillingStore {
  readonly accounts = new Map<string, ApiBillingAccountRow>();
  readonly invoices = new Map<string, ApiInvoiceRow>();
  readonly closed: ApiUsageMonthlyRow[] = [];
  readonly billingStatus = new Map<string, ApiBillingStatus>();
  /** A signal with its application's owner; `networkId` omitted is a business's (P100h). */
  readonly signals: (ApiSignalRow & { businessId: string | null; networkId?: string | null })[] =
    [];
  readonly detections: ApiAbuseDetectionRow[] = [];
  readonly alerts = new Map<string, Set<number>>();
  readonly locks: string[] = [];
  private sequence = 0;

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work({} as never);
  }

  /** Keyed by `ownerKey` — a business's account and a network's never share a key (P100h). */
  async findAccount(owner: ApiOwner): Promise<ApiBillingAccountRow | null> {
    return this.accounts.get(ownerKey(owner)) ?? null;
  }

  async upsertAccount(owner: ApiOwner, billingUserId: string): Promise<ApiBillingAccountRow> {
    const row = { ...ownerIds(owner), billingUserId, createdAt: AT, updatedAt: AT };
    this.accounts.set(ownerKey(owner), row);
    return row;
  }

  async pastDueApplicationsOf(): Promise<string[]> {
    return [...this.billingStatus.entries()]
      .filter(([, status]) => status === 'past_due')
      .map(([id]) => id);
  }

  async closedMonthsToInvoice(limit: number): Promise<ApiUsageMonthlyRow[]> {
    return this.closed
      .filter(
        (month) =>
          ![...this.invoices.values()].some(
            (invoice) =>
              invoice.applicationId === month.applicationId && invoice.month === month.month,
          ),
      )
      .slice(0, limit);
  }

  async lockApplicationBilling(applicationId: string): Promise<void> {
    this.locks.push(applicationId);
  }

  async insertInvoice(invoice: NewApiInvoice): Promise<ApiInvoiceRow | null> {
    const exists = [...this.invoices.values()].some(
      (row) => row.applicationId === invoice.applicationId && row.month === invoice.month,
    );
    if (exists) return null;
    this.sequence += 1;
    const { owner, ...terms } = invoice;
    const row: ApiInvoiceRow = {
      ...terms,
      ...ownerIds(owner),
      id: `00000000-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`,
      attempts: 0,
      transactionId: null,
      lastError: null,
      paidAt: null,
      createdAt: AT,
      updatedAt: AT,
    };
    this.invoices.set(row.id, row);
    return row;
  }

  async findInvoice(id: string): Promise<ApiInvoiceRow | null> {
    return this.invoices.get(id) ?? null;
  }

  async lockInvoice(id: string): Promise<ApiInvoiceRow | null> {
    return this.invoices.get(id) ?? null;
  }

  async claimAttempt(id: string, seen: number): Promise<ApiInvoiceRow | null> {
    return this.claim(id, seen, 'pending');
  }

  async claimManualAttempt(id: string, seen: number): Promise<ApiInvoiceRow | null> {
    return this.claim(id, seen, 'failed');
  }

  async citeTransaction(id: string, transactionId: string | null): Promise<void> {
    this.patch(id, { transactionId });
  }

  async markPaid(id: string, transactionId: string, at: Date): Promise<void> {
    this.patch(id, { status: 'paid', transactionId, paidAt: at, lastError: null });
  }

  async markFailed(id: string, reason: string): Promise<void> {
    this.patch(id, { status: 'failed', lastError: reason });
  }

  async countFailed(applicationId: string): Promise<number> {
    return [...this.invoices.values()].filter(
      (row) => row.applicationId === applicationId && row.status === 'failed',
    ).length;
  }

  async setBillingStatus(applicationId: string, status: ApiBillingStatus): Promise<void> {
    this.billingStatus.set(applicationId, status);
  }

  async pendingInvoices(limit: number): Promise<ApiInvoiceRow[]> {
    return [...this.invoices.values()].filter((row) => row.status === 'pending').slice(0, limit);
  }

  async invoicesOf(owner: ApiOwner): Promise<ApiInvoiceRow[]> {
    return [...this.invoices.values()].filter((row) => ownsRow(owner, row));
  }

  async signalsOn(
    day: string,
  ): Promise<(ApiOwnerIds & { applicationId: string; signal: ApiUsageSignal; count: number })[]> {
    return this.signals
      .filter((row) => row.day === day)
      .map(({ applicationId, businessId, networkId, signal, count }) => ({
        applicationId,
        businessId,
        networkId: networkId ?? null,
        signal,
        count,
      }));
  }

  async recordDetection(
    request: Omit<ApiAbuseDetectionRow, 'id' | 'caseId' | 'createdAt' | keyof ApiOwnerIds> & {
      owner: ApiOwner;
    },
  ) {
    const { owner, ...rest } = request;
    const input = { ...rest, ...ownerIds(owner) };
    const exists = this.detections.some(
      (row) =>
        row.applicationId === input.applicationId &&
        row.day === input.day &&
        row.kind === input.kind,
    );
    if (exists) return null;
    const row: ApiAbuseDetectionRow = {
      ...input,
      id: `d${String(this.detections.length + 1)}`,
      caseId: null,
      createdAt: AT,
    };
    this.detections.push(row);
    return row;
  }

  async citeCase(id: string, caseId: string): Promise<void> {
    const index = this.detections.findIndex((row) => row.id === id);
    const row = this.detections[index];
    if (row !== undefined) this.detections[index] = { ...row, caseId };
  }

  async alertsSent(applicationId: string, month: string): Promise<number[]> {
    return [...(this.alerts.get(`${applicationId}|${month}`) ?? [])];
  }

  async recordAlerts(applicationId: string, month: string, percents: readonly number[]) {
    const key = `${applicationId}|${month}`;
    const set = this.alerts.get(key) ?? new Set<number>();
    const inserted = percents.filter((percent) => !set.has(percent));
    for (const percent of inserted) set.add(percent);
    this.alerts.set(key, set);
    return inserted;
  }

  private claim(id: string, seen: number, status: 'pending' | 'failed'): ApiInvoiceRow | null {
    const row = this.invoices.get(id);
    if (row?.status !== status || row.attempts !== seen) return null;
    return this.patch(id, { attempts: row.attempts + 1 });
  }

  private patch(id: string, patch: Partial<ApiInvoiceRow>): ApiInvoiceRow {
    const row = this.invoices.get(id);
    if (row === undefined) throw new Error(`no invoice ${id}`);
    const next = { ...row, ...patch };
    this.invoices.set(id, next);
    return next;
  }
}
