/**
 * TASK-252 · PRD §12 q1480: the phone hands a merchant to the consumer site's
 * `/for-business` and an owner to the web claim form, in the browser, on this
 * build's own deployment (`EXPO_PUBLIC_SITE_URL`, `https://jeiger.test` here).
 */

import * as WebBrowser from 'expo-web-browser';

import { claimListingUrl, forBusinessUrl, openOnSite } from '@/lib/for-business';

jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => undefined) }));

describe('the merchant links (TASK-252)', () => {
  it('points at /for-business on the build’s own site', () => {
    expect(forBusinessUrl()).toBe('https://jeiger.test/for-business');
  });

  it('opens the web claim form for one listing, its id encoded', () => {
    expect(claimListingUrl('7d3c1a7e-0000-4000-8000-000000000001')).toBe(
      'https://jeiger.test/biz/claim?businessId=7d3c1a7e-0000-4000-8000-000000000001',
    );
    expect(claimListingUrl('a b&c')).toBe('https://jeiger.test/biz/claim?businessId=a%20b%26c');
  });

  it('opens the page in the in-app browser', async () => {
    await openOnSite(forBusinessUrl());
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://jeiger.test/for-business');
  });
});
