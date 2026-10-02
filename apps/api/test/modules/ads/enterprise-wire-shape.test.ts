/**
 * The enterprise ads mappers parse with the strict contracts schemas the
 * consoles read them with (P101j, the event-wire-shape rule): a field an
 * API mapper adds and the contracts schema does not know makes every client
 * read of it fail, and no API test would notice.
 */

import {
  AdContractInvoiceListSchema,
  AdConversionKeyListSchema,
  AdContractPageSchema,
  AdTrackingNumberListSchema,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  toConversionKey,
  toTrackingNumber,
} from '../../../src/modules/ads/attribution/attribution.views.js';
import { toContract, toContractInvoice } from '../../../src/modules/ads/ads.views.js';

const ORG = '11111111-2222-4333-8444-555555555555';
const CONTRACT = '66666666-6666-4666-8666-666666666666';
const LINE = '77777777-6666-4666-8666-666666666666';
const AT = new Date('2026-10-01T10:00:00.000Z');

const contractRow = {
  id: CONTRACT,
  organizationId: ORG,
  status: 'offered',
  billingStatus: 'active',
  currency: 'GBP',
  timezone: 'Europe/London',
  invoicePeriod: 'monthly',
  netDays: 30,
  startsOn: '2026-10-01',
  endsOn: null,
  note: 'Autumn',
  billingUserId: null,
  acceptedAt: null,
  endedAt: null,
  endNote: null,
  createdAt: AT,
  updatedAt: AT,
};
const lineRow = {
  id: LINE,
  contractId: CONTRACT,
  product: 'showcase',
  pricing: 'cpc',
  priceMinor: '45',
  dailyCapMinor: '5000',
  locationIds: [],
};

describe('the enterprise ads wire', () => {
  it('answers the admin contract page as AdContractPageSchema parses it', () => {
    const page = { items: [toContract(contractRow as never, [lineRow as never])], total: 1 };
    expect(AdContractPageSchema.safeParse(page).error?.issues ?? []).toEqual([]);
  });

  it('answers an organization’s invoices and tracking numbers as their list schemas parse them', () => {
    const invoice = toContractInvoice({
      id: LINE,
      businessId: null,
      organizationId: ORG,
      contractId: CONTRACT,
      billingUserId: null,
      currency: 'GBP',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      amountMinor: '1234',
      feesMinor: '0',
      spendMillis: '1234000',
      status: 'failed',
      transactionId: null,
      attempts: 1,
      dueAt: AT,
      createdAt: AT,
    } as never);
    expect(AdContractInvoiceListSchema.safeParse({ items: [invoice] }).error?.issues ?? []).toEqual(
      [],
    );
    const number = toTrackingNumber({
      id: LINE,
      organizationId: ORG,
      campaignId: CONTRACT,
      businessId: ORG,
      number: '+442071838750',
      provider: 'twilio',
      providerRef: 'PN123',
      createdAt: AT,
      releasedAt: null,
    });
    expect(AdTrackingNumberListSchema.safeParse({ items: [number] }).error?.issues ?? []).toEqual(
      [],
    );
  });

  it('answers an organization’s conversion keys as AdConversionKeyListSchema parses them (P101k)', () => {
    const key = toConversionKey({
      id: LINE,
      organizationId: ORG,
      secretHint: 'acsec_ab',
      createdAt: AT,
      lastUsedAt: null,
      revokedAt: null,
    } as never);
    expect(AdConversionKeyListSchema.safeParse({ items: [key] }).error?.issues ?? []).toEqual([]);
  });
});
