/**
 * The words the phone's CMS screens and ad slots say (TASK-094h).
 *
 * The web's English (`apps/web/messages/en.json`, `cms` and `ads.slot`),
 * because the phone has no message catalogue — wording stays per surface, the
 * decisions are `@jeiger/contracts`' (`cms-presentation.ts`, P88g's rule).
 */

import type { AdCta, LegalDocumentKind } from '@jeiger/contracts';

export const LEGAL_KIND_LABELS: Readonly<Record<LegalDocumentKind, string>> = {
  terms: 'Terms of Service',
  privacy: 'Privacy Policy',
  community_guidelines: 'Community Guidelines',
  safety_policy: 'Safety Policy',
};

export const CMS_COPY = {
  dismiss: 'Dismiss',
  announcementDismiss: (title: string): string => `Dismiss “${title}”`,
  announcementMore: 'Learn more',
  consentHeading: 'We have updated our policies',
  consentBody: (title: string): string => `A new version of the ${title} needs your agreement.`,
  consentRead: (title: string): string => `Read the ${title}`,
  consentAccept: (title: string): string => `I accept the ${title}`,
  consentPending: 'Recording…',
  consentStale: 'A newer version was published since this screen loaded. Read it, then accept.',
  legalHeading: 'Legal',
  legalVersion: (version: number): string => `Version ${String(version)}`,
  legalEffective: (date: string): string => `in effect from ${date}`,
  legalSuperseded: 'A newer version of this document has replaced this one.',
  legalReadCurrent: 'Read the current version',
  legalChanges: 'What changed',
  legalNotPublishedTitle: 'Not published yet',
  legalNotPublished: 'This document has not been published yet. Please check back later.',
  pageNotFound: 'There is no page here.',
  pageTitle: 'Page',
  menuHeading: 'More from JEIGER',
  opensInBrowser: 'opens in your browser',
} as const;

export const AD_COPY = {
  heading: 'Sponsored',
  sponsored: 'Sponsored',
  adFree: 'Ad-free with your plan.',
  removeAds: 'Remove ads',
  // q996 · a co-branded creative's partner, beside the brand.
  coBrand: (name: string): string => `With ${name}`,
  // q987 · the call button to a unit's call-tracking number.
  call: 'Call',
  callNamed: (name: string): string => `Call ${name}`,
  // q987 · TASK-101p: a sponsored visit's code to show at the till.
  counter: {
    heading: 'Buying in store?',
    explain: 'Show a code at the counter so the store knows this ad brought you.',
    show: 'Show my code',
    codeLabel: (spelled: string): string => `Counter code ${spelled}`,
    validUntil: (when: string): string => `Valid until ${when}.`,
    expired: 'This offer has ended for this visit.',
  },
  cta: {
    learn_more: 'Learn more',
    view: 'View',
    book: 'Book',
    message: 'Message',
    shop: 'Shop',
  } satisfies Readonly<Record<AdCta, string>>,
} as const;
