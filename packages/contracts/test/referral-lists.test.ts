/**
 * A listing's referrals and reported orders, as lists (TASK-339 · `MON-6`).
 */

import { describe, expect, it } from 'vitest';

import { ORDER_EVENT_STATUSES } from '../src/menus.js';
import { ORDERING_RECONCILIATIONS } from '../src/ordering-statements.js';
import {
  AdminReportedOrderItemSchema,
  ClickOutItemSchema,
  OrderingReferralItemSchema,
  REPORTED_ORDER_STANDINGS,
  ReportedOrderItemSchema,
  reportedOrderStanding,
} from '../src/referral-lists.js';

const ID = '10c10c10-0000-4000-8000-000000000001';
const AT = '2026-12-29T10:00:00.000Z';

describe('where a reported order stands', () => {
  it('is pending until a statement decides it, then approved or rejected', () => {
    expect(reportedOrderStanding('completed', 'unreconciled')).toBe('pending');
    expect(reportedOrderStanding('completed', 'settled')).toBe('approved');
    expect(reportedOrderStanding('completed', 'rejected')).toBe('rejected');
  });

  it('is reversed once the provider cancelled it, whatever a statement said', () => {
    for (const reconciliation of ORDERING_RECONCILIATIONS) {
      expect(reportedOrderStanding('cancelled', reconciliation)).toBe('reversed');
    }
  });

  it('answers a catalogued standing for every stored pair', () => {
    for (const status of ORDER_EVENT_STATUSES) {
      for (const reconciliation of ORDERING_RECONCILIATIONS) {
        expect(REPORTED_ORDER_STANDINGS).toContain(reportedOrderStanding(status, reconciliation));
      }
    }
  });
});

describe('a row of a list', () => {
  const referral = {
    id: ID,
    provider: 'courier',
    mode: 'delivery',
    surface: 'search',
    createdAt: AT,
    reported: false,
  };
  const order = {
    id: ID,
    provider: 'courier',
    providerOrderId: 'order-1',
    mode: 'delivery',
    surface: 'phone',
    subtotalMinor: 4000,
    currency: 'USD',
    standing: 'pending',
    completedAt: AT,
    cancelledAt: null,
  };
  const click = { id: ID, kind: 'venue_booking', surface: 'web', createdAt: AT };

  it('is accepted as written', () => {
    expect(OrderingReferralItemSchema.safeParse(referral).success).toBe(true);
    expect(ReportedOrderItemSchema.safeParse(order).success).toBe(true);
    expect(ClickOutItemSchema.safeParse(click).success).toBe(true);
  });

  it('has no field for a person, on any of the three', () => {
    for (const extra of [{ userId: ID }, { email: 'a@example.com' }, { ip: '203.0.113.9' }]) {
      expect(OrderingReferralItemSchema.safeParse({ ...referral, ...extra }).success).toBe(false);
      expect(ReportedOrderItemSchema.safeParse({ ...order, ...extra }).success).toBe(false);
      expect(ClickOutItemSchema.safeParse({ ...click, ...extra }).success).toBe(false);
    }
  });

  it('keeps the commission off the restaurant’s order and on the administrator’s', () => {
    expect(ReportedOrderItemSchema.safeParse({ ...order, commissionMinor: 200 }).success).toBe(
      false,
    );
    const admin = {
      ...order,
      businessId: ID,
      referralId: ID,
      commissionMinor: 200,
      status: 'completed',
      reconciliation: 'unreconciled',
    };
    expect(AdminReportedOrderItemSchema.safeParse(admin).success).toBe(true);
    expect(AdminReportedOrderItemSchema.safeParse({ ...admin, userId: ID }).success).toBe(false);
  });
});
