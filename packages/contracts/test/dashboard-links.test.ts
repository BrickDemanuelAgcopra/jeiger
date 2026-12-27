import { describe, expect, it } from 'vitest';

import {
  DASHBOARD_DEEP_LINK_TEMPLATES,
  dashboardPath,
  isDashboardPath,
} from '../src/dashboard-links.js';
import { DeepLinkTemplateSchema } from '../src/notifications.js';

const BUSINESS = '44444444-2222-4333-8444-555555555555';

describe('dashboard links', () => {
  it('are templates a renderer can use, and paths the redirect accepts', () => {
    for (const template of Object.values(DASHBOARD_DEEP_LINK_TEMPLATES)) {
      expect(DeepLinkTemplateSchema.safeParse(template).success, template).toBe(true);
      expect(isDashboardPath(template.replace(/\{\{\w+\}\}/gu, BUSINESS)), template).toBe(true);
    }
    expect(dashboardPath(BUSINESS, 'quotes', 'appointments')).toBe(
      `/b/${BUSINESS}/quotes/appointments`,
    );
  });

  it.each([
    '/b',
    '/b/',
    '/b/not-a-uuid/inbox',
    `/b/${BUSINESS}/`,
    `/b/${BUSINESS}//evil.example`,
    `/b/${BUSINESS}/../../admin`,
    `/b/${BUSINESS}/%2e%2e/admin`,
    `/b/${BUSINESS}/inbox?next=x`,
    `//evil.example/b/${BUSINESS}`,
    `/businesses/${BUSINESS}`,
  ])('refuses %s', (path) => {
    expect(isDashboardPath(path)).toBe(false);
  });
});
