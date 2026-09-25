/** Valid bodies of every CMS type, for tests to start from and change one thing. */

import {
  CMS_VISIBLE_TO_ANYONE,
  type CmsAnnouncementBody,
  type CmsHomeSectionBody,
  type CmsNavItem,
  type CmsNavMenuBody,
  type CmsPageBody,
  type CmsSeoBody,
  type CmsVisibility,
  type LegalDocumentBody,
} from '@jeiger/contracts';

export const pageBody = (patch: Partial<CmsPageBody> = {}): CmsPageBody => ({
  kind: 'about',
  locales: {
    en: {
      title: 'About JEIGER',
      summary: 'Who we are.',
      blocks: [{ type: 'paragraph', text: 'One platform for places, groups and dates.' }],
      seo: { title: null, description: null },
    },
  },
  ogMediaId: null,
  noindex: false,
  ...patch,
});

export const legalBody = (requiresAcceptance: boolean, text = 'Be kind.'): LegalDocumentBody => ({
  locales: {
    en: {
      title: 'Terms of Service',
      blocks: [{ type: 'paragraph', text }],
      seo: { title: null, description: null },
      changeSummary: requiresAcceptance ? 'We changed the terms.' : null,
    },
  },
  requiresAcceptance,
});

export const sectionBody = (patch: Partial<CmsHomeSectionBody> = {}): CmsHomeSectionBody => ({
  kind: 'banner',
  region: 'global',
  afterPosition: 0,
  startsAt: null,
  endsAt: null,
  locales: { en: { title: 'Summer in the city', subtitle: null } },
  mediaId: null,
  href: '/summer',
  items: [],
  ...patch,
});

export const visibility = (patch: Partial<CmsVisibility> = {}): CmsVisibility => ({
  ...CMS_VISIBLE_TO_ANYONE,
  ...patch,
});

export const navItem = (id: string, patch: Partial<CmsNavItem> = {}): CmsNavItem => ({
  id,
  parentId: null,
  icon: null,
  href: `/${id}`,
  labels: { en: id.toUpperCase() },
  visibility: visibility(),
  ...patch,
});

export const menuBody = (items: CmsNavItem[]): CmsNavMenuBody => ({ items });

export const announcementBody = (
  patch: Partial<CmsAnnouncementBody> = {},
): CmsAnnouncementBody => ({
  tone: 'promotion',
  startsAt: null,
  endsAt: null,
  locales: { en: { title: 'Holiday market', body: 'Every Saturday in December.', ctaLabel: null } },
  href: null,
  dismissible: true,
  visibility: visibility(),
  ...patch,
});

export const seoBody = (patch: Partial<CmsSeoBody> = {}): CmsSeoBody => ({
  locales: { en: { title: 'JEIGER — places, groups and dates', description: null } },
  ogMediaId: null,
  noindex: false,
  ...patch,
});
