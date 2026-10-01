/**
 * P91b · the burst and scrape detectors (`ApiAbuseScanService`) and usage
 * alerts to the billing member (`UsageAlertService`) — ADR-119 §5, §6.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ConfigStore } from '../../../../src/modules/config/config-store.service.js';
import {
  API_ABUSE_DETECTOR,
  ApiAbuseScanService,
} from '../../../../src/modules/monetization/public-api/abuse/api-abuse-scan.service.js';
import type {
  ApiBillingAnnouncer,
  UsageAlert,
} from '../../../../src/modules/monetization/public-api/billing/api-billing.announcer.js';
import type { ApiBillingStore } from '../../../../src/modules/monetization/public-api/billing/api-billing.store.js';
import { UsageAlertService } from '../../../../src/modules/monetization/public-api/usage/usage-alert.service.js';
import type { TrustDetectionInput } from '../../../../src/modules/trust/detections/trust-detections.port.js';
import { FakeBillingStore } from './support/billing-fakes.js';
import { APPLICATION, BUSINESS, applicationRow } from './support/public-api-fakes.js';
import { businessOwner } from '../../../../src/modules/monetization/public-api/public-api.owner.js';

const NOW = new Date('2026-09-26T10:35:00.000Z');
const TODAY = '2026-09-26';
const YESTERDAY = '2026-09-25';

function configWith(values: Record<string, unknown>): ConfigStore {
  return {
    get: async (key: string) => {
      if (!(key in values)) throw new Error(`no ${key}`);
      return values[key];
    },
  } as unknown as ConfigStore;
}

function scanner(
  store: FakeBillingStore,
  values: Record<string, unknown>,
  filed: TrustDetectionInput[],
  fail = false,
) {
  return new ApiAbuseScanService(store as unknown as ApiBillingStore, configWith(values), {
    open: async (input: TrustDetectionInput) => {
      if (fail) throw new Error('trust is down');
      filed.push(input);
      return { caseId: `case-${String(filed.length)}`, opened: true };
    },
  });
}

const REASON = { 'public_api.abuse_report_reason': 'api_abuse' };

describe('ApiAbuseScanService', () => {
  it('reads nothing while no threshold is set — the shipped state', async () => {
    const store = new FakeBillingStore();
    let reads = 0;
    store.signalsOn = async () => {
      reads += 1;
      return [];
    };
    const filed: TrustDetectionInput[] = [];
    // Unset (no row, no default)…
    expect(await scanner(store, REASON, filed).scan(NOW)).toEqual({
      days: [],
      findings: 0,
      filed: 0,
    });
    // …and set with both detectors off.
    await scanner(
      store,
      { ...REASON, 'public_api.abuse_thresholds': { burst: null, scrape: null } },
      filed,
    ).scan(NOW);
    expect(reads).toBe(0);
  });

  it('records a finding before filing it, files it about the business once, and says what it saw', async () => {
    const store = new FakeBillingStore();
    store.signals.push(
      {
        applicationId: APPLICATION,
        businessId: BUSINESS,
        day: TODAY,
        signal: 'rate_limited',
        count: 50,
      },
      { applicationId: APPLICATION, businessId: BUSINESS, day: TODAY, signal: 'paged', count: 2 },
      {
        applicationId: APPLICATION,
        businessId: BUSINESS,
        day: YESTERDAY,
        signal: 'paged',
        count: 900,
      },
    );
    const filed: TrustDetectionInput[] = [];
    const scan = scanner(
      store,
      { ...REASON, 'public_api.abuse_thresholds': { burst: 50, scrape: 500 } },
      filed,
    );

    expect(await scan.scan(NOW)).toEqual({ days: [YESTERDAY, TODAY], findings: 2, filed: 2 });
    expect(
      filed.map((input) => [input.entityType, input.entityId, input.reason, input.detector]),
    ).toEqual([
      ['business', BUSINESS, 'api_abuse', API_ABUSE_DETECTOR],
      ['business', BUSINESS, 'api_abuse', API_ABUSE_DETECTOR],
    ]);
    expect(filed[0]?.note).toBe(
      `API application ${APPLICATION} recorded 900 paged list calls on ${YESTERDAY} (the scrape threshold is 500).`,
    );
    expect(
      store.detections.map((row) => [row.day, row.kind, row.observed, row.threshold, row.caseId]),
    ).toEqual([
      [YESTERDAY, 'scrape', 900, 500, 'case-1'],
      [TODAY, 'burst', 50, 50, 'case-2'],
    ]);

    // Every later scan of the same days finds the rows already there and files nothing.
    store.signals.push({
      applicationId: APPLICATION,
      businessId: BUSINESS,
      day: TODAY,
      signal: 'rate_limited',
      count: 80,
    });
    expect(await scan.scan(NOW)).toMatchObject({ findings: 0, filed: 0 });
    expect(filed).toHaveLength(2);
  });

  it('keeps a finding it could not file, marked unfiled, and never files it twice', async () => {
    const store = new FakeBillingStore();
    store.signals.push({
      applicationId: APPLICATION,
      businessId: BUSINESS,
      day: TODAY,
      signal: 'rate_limited',
      count: 9,
    });
    const filed: TrustDetectionInput[] = [];
    const values = { ...REASON, 'public_api.abuse_thresholds': { burst: 5, scrape: null } };
    expect(await scanner(store, values, filed, true).scan(NOW)).toMatchObject({
      findings: 1,
      filed: 0,
    });
    expect(store.detections[0]?.caseId).toBeNull();
    await scanner(store, values, filed).scan(NOW);
    expect(filed).toEqual([]);
  });

  it('decides nothing: the abuse folder never reaches for a suspension, a revocation or an enforcement', () => {
    // P58's "by the absence of a code path": a detector files a case, and every
    // action on the business is a moderator's or an administrator's.
    const folder = join(
      import.meta.dirname,
      '../../../../src/modules/monetization/public-api/abuse',
    );
    for (const file of readdirSync(folder)) {
      const source = readFileSync(join(folder, file), 'utf8');
      for (const forbidden of [
        /setApplicationStatus/u,
        /\.revoke\(/u,
        /suspend\(/u,
        /EnforcementService/u,
        /RESTRICTIONS/u,
        /'trust\.action'/u,
        /setBillingStatus/u,
      ]) {
        expect(source, `${file} must not match ${String(forbidden)}`).not.toMatch(forbidden);
      }
    }
  });
});

describe('UsageAlertService', () => {
  function alerting(store: FakeBillingStore, percents: readonly number[]) {
    const sent: UsageAlert[] = [];
    const announcer = {
      usageAlert: async (alert: UsageAlert) => {
        sent.push(alert);
      },
    } as unknown as ApiBillingAnnouncer;
    const service = new UsageAlertService(
      store as unknown as ApiBillingStore,
      configWith({ 'public_api.usage_alert_percents': percents }),
      announcer,
    );
    return { service, sent };
  }

  it('tells the billing member once per percentage, and about the higher of two crossed at once', async () => {
    const store = new FakeBillingStore();
    await store.upsertAccount(businessOwner(BUSINESS), 'payer');
    const { service, sent } = alerting(store, [80, 100]);
    const application = applicationRow();

    expect(await service.check(application, '2026-09', 700, 1_000)).toBeNull();
    expect(await service.check(application, '2026-09', 850, 1_000)).toBe(80);
    expect(await service.check(application, '2026-09', 900, 1_000)).toBeNull();
    expect(await service.check(application, '2026-10', 1_200, 1_000)).toBe(100);
    expect(sent.map((alert) => [alert.month, alert.percent, alert.recipientUserId])).toEqual([
      ['2026-09', 80, 'payer'],
      ['2026-10', 100, 'payer'],
    ]);
    expect(await store.alertsSent(APPLICATION, '2026-10')).toEqual([80, 100]);
  });

  it('sends nothing when a concurrent rollup recorded the percentage first', async () => {
    const store = new FakeBillingStore();
    const { service, sent } = alerting(store, [80]);
    store.alertsSent = async () => [];
    await store.recordAlerts(APPLICATION, '2026-09', [80]);
    expect(await service.check(applicationRow(), '2026-09', 900, 1_000)).toBeNull();
    expect(sent).toEqual([]);
  });

  it('never fails the rollup, and is silent when alerts are switched off', async () => {
    const store = new FakeBillingStore();
    const { service, sent } = alerting(store, []);
    expect(await service.check(applicationRow(), '2026-09', 5_000, 1_000)).toBeNull();
    store.alertsSent = async () => {
      throw new Error('database is down');
    };
    const broken = alerting(store, [80]).service;
    await expect(broken.check(applicationRow(), '2026-09', 5_000, 1_000)).resolves.toBeNull();
    expect(sent).toEqual([]);
  });
});
