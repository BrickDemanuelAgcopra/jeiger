import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppHeader } from '../src/components/app-header.js';
import { appHeaderLinkClass } from '../src/components/app-header-link.js';

/**
 * The slots TASK-117c added so an app can draw the header with its own brand,
 * its own links and its own skip link — without the defaults changing for the
 * kit's reference rendering.
 */
describe('AppHeader', () => {
  it('keeps its defaults: the wordmark, its own skip link and the nav list', () => {
    render(<AppHeader nav={[{ id: 'home', label: 'Home', href: '/', current: true }]} />);
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('link', { name: 'Skip to content' })).toHaveAttribute(
      'href',
      '#main',
    );
    expect(header.querySelector('[data-slot="wordmark"]')).not.toBeNull();
    expect(within(header).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('draws a caller’s brand, navigation and theme label in their place', () => {
    render(
      <AppHeader
        brand={<a href="/">Northwind home</a>}
        navigation={
          <ul>
            <li>
              <a href="/groups">Grupos</a>
            </li>
          </ul>
        }
        nav={[{ id: 'ignored', label: 'Ignored', href: '/ignored' }]}
        skipLink={false}
        theme="dark"
        onThemeChange={() => undefined}
        themeToggleLabel="Cambiar al tema claro"
      />,
    );
    const header = screen.getByRole('banner');
    expect(within(header).queryByRole('link', { name: 'Skip to content' })).toBeNull();
    expect(header.querySelector('[data-slot="wordmark"]')).toBeNull();
    expect(within(header).getByRole('link', { name: 'Northwind home' })).toBeInTheDocument();

    const nav = within(header).getByRole('navigation', { name: 'Primary' });
    expect(within(nav).getByRole('link', { name: 'Grupos' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Ignored' })).toBeNull();
    expect(
      within(header).getByRole('button', { name: 'Cambiar al tema claro' }),
    ).toBeInTheDocument();
  });

  it('hides the search field below md, keeping a spacer so the trailing controls stay right', () => {
    render(<AppHeader search={<input aria-label="Search" />} />);
    const field = screen.getByRole('textbox', { name: 'Search' });
    expect(field.parentElement).toHaveClass('hidden', 'md:block');
    expect(field.parentElement?.nextElementSibling).toHaveClass('flex-1', 'md:hidden');
  });

  it('gives a caller’s links the same look as its own', () => {
    expect(appHeaderLinkClass(true)).toContain('bg-surface-muted text-foreground');
    expect(appHeaderLinkClass(false)).toContain('text-foreground-muted');
  });
});
