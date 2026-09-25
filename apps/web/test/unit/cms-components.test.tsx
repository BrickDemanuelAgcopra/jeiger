/**
 * The CMS's client-side pieces (P90b · `CMS-1`): the announcement banners'
 * dismissal, the header menu, the home-page bands and the link rule.
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CmsAnnouncementView, FeedSection } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import es from '../../messages/es.json';

import { AnnouncementBanners } from '@/components/cms/announcement-banners';
import { CmsHeaderNav } from '@/components/cms/cms-nav';
import { CmsLink } from '@/components/cms/cms-link';
import { FeedSections } from '@/components/feed/feed-sections';
import { announcementDismissKey } from '@/lib/cms-view';

function withIntl(node: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {node}
    </NextIntlClientProvider>,
  );
}

const announcement = (overrides: Partial<CmsAnnouncementView> = {}): CmsAnnouncementView => ({
  key: 'maintenance',
  version: 1,
  tone: 'warning',
  locale: 'en',
  title: 'Planned maintenance',
  body: 'Saturday night.',
  ctaLabel: null,
  href: null,
  external: false,
  dismissible: true,
  endsAt: null,
  ...overrides,
});

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

describe('every CMS message has a Spanish counterpart', () => {
  it('the same keys in both catalogues', () => {
    const keys = (value: object, prefix = ''): string[] =>
      Object.entries(value).flatMap(([key, child]) =>
        typeof child === 'object' && child !== null
          ? keys(child as object, `${prefix}${key}.`)
          : [`${prefix}${key}`],
      );
    expect(keys(es.cms).toSorted()).toEqual(keys(messages.cms).toSorted());
  });
});

describe('AnnouncementBanners', () => {
  it('hides a dismissed announcement and remembers it by key and version', () => {
    withIntl(<AnnouncementBanners announcements={[announcement()]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss “Planned maintenance”' }));
    expect(screen.queryByText('Planned maintenance')).toBeNull();
    expect(localStorage.getItem(announcementDismissKey('maintenance', 1))).toBe('true');
  });

  it('shows an edited announcement again', () => {
    localStorage.setItem(announcementDismissKey('maintenance', 1), 'true');
    withIntl(
      <AnnouncementBanners announcements={[announcement({ key: 'maintenance', version: 2 })]} />,
    );
    expect(screen.getByText('Planned maintenance')).toBeTruthy();
  });

  it('draws no dismiss control on one the editor made permanent', () => {
    withIntl(
      <AnnouncementBanners announcements={[announcement({ key: 'outage', dismissible: false })]} />,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('links the call to action through the CMS link rule', () => {
    withIntl(
      <AnnouncementBanners
        announcements={[
          announcement({
            key: 'sale',
            href: 'https://blog.example.com/sale',
            ctaLabel: 'Read more',
            external: true,
          }),
        ]}
      />,
    );
    const link = screen.getByRole('link', { name: /Read more/u });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('CmsLink', () => {
  it('draws anything but a path or https: as text', () => {
    withIntl(<CmsLink href="javascript:alert(1)">bad</CmsLink>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('bad')).toBeTruthy();
  });

  it('links a path on this site in the same tab', () => {
    withIntl(<CmsLink href="/p/help">Help</CmsLink>);
    const link = screen.getByRole('link', { name: 'Help' });
    expect(link.getAttribute('href')).toBe('/p/help');
    expect(link.getAttribute('target')).toBeNull();
  });
});

describe('CmsHeaderNav', () => {
  it('draws the items it was given, a parent as a disclosure that still links to itself', () => {
    withIntl(
      <CmsHeaderNav
        items={[
          { id: 'help', label: 'Help', href: '/p/help', external: false, icon: null, children: [] },
          {
            id: 'more',
            label: 'More',
            href: '/p/about',
            external: false,
            icon: 'info',
            children: [
              {
                id: 'careers',
                label: 'Careers',
                href: '/p/careers',
                external: false,
                icon: null,
                children: [],
              },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByRole('link', { name: 'Help' }).getAttribute('href')).toBe('/p/help');
    const group = screen.getByText('More', { selector: 'summary' }).closest('details');
    expect(group).not.toBeNull();
    const inside = within(group as HTMLElement);
    expect(inside.getByRole('link', { name: 'More' }).getAttribute('href')).toBe('/p/about');
    expect(inside.getByRole('link', { name: 'Careers' }).getAttribute('href')).toBe('/p/careers');
  });
});

describe('FeedSections', () => {
  const band = (overrides: Partial<FeedSection>): FeedSection => ({
    key: 'band',
    kind: 'section',
    title: 'A band',
    subtitle: null,
    imageUrl: null,
    href: null,
    afterPosition: 0,
    items: [],
    ...overrides,
  });

  it('draws a featured band as cards linking to their paths, and never off-site', () => {
    render(
      <FeedSections
        position={0}
        sections={[
          band({
            key: 'featured',
            kind: 'featured_businesses',
            title: 'Featured',
            items: [
              { title: 'Café Uno', subtitle: null, imageUrl: null, href: '/biz/cafe-uno' },
              { title: 'Café Uno', subtitle: null, imageUrl: null, href: '//evil.example' },
            ],
          }),
        ]}
      />,
    );
    const section = screen.getByRole('region', { name: 'Featured' });
    expect(section.getAttribute('data-band-layout')).toBe('cards');
    const links = within(section).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/biz/cafe-uno']);
    expect(within(section).getAllByText('Café Uno')).toHaveLength(2);
  });

  it('draws testimonials as quotations', () => {
    render(
      <FeedSections
        position={0}
        sections={[
          band({
            key: 'love',
            kind: 'testimonials',
            title: 'People say',
            items: [{ title: 'Loved it.', subtitle: 'Ana', imageUrl: null, href: null }],
          }),
        ]}
      />,
    );
    expect(screen.getByText('Loved it.').tagName).toBe('BLOCKQUOTE');
  });

  it('draws only the bands for its position', () => {
    render(<FeedSections position={0} sections={[band({ afterPosition: 12 })]} />);
    expect(screen.queryByRole('region')).toBeNull();
  });
});
