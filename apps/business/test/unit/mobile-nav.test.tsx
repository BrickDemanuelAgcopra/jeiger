/**
 * The section menu on a phone (TASK-308 · `BIZ-13`): each console's own sidebar,
 * in a sheet opened from the header, closed by the link that is pressed.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/b/one/products' }));
// A link that stays on the page, so the test sees what the press itself did.
vi.mock('next/link', () => ({
  default: ({ children, onClick, ...props }: React.ComponentProps<'a'>) => (
    <a
      {...props}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    >
      {children}
    </a>
  ),
}));

import messages from '../../messages/en.json';
import { MobileNav } from '@/components/shell/mobile-nav';
import { Sidebar } from '@/components/shell/sidebar';
import { MOBILE_NAV_SLOT } from '@/lib/mobile-nav-slot';
import { visibleNodes } from '@/lib/nav';

const PERMISSIONS = ['permission.business.edit', 'permission.inbox.manage'];

function draw(withSlot = true) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {withSlot ? <div id={MOBILE_NAV_SLOT} /> : null}
      <MobileNav title="Harbour Books">
        <Sidebar businessId="one" permissions={PERMISSIONS} />
      </MobileNav>
    </NextIntlClientProvider>,
  );
}

describe('MobileNav', () => {
  it('opens the same sections as the sidebar, under the business’s name', async () => {
    draw();
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }));

    const sheet = screen.getByRole('dialog', { name: 'Harbour Books' });
    expect(within(sheet).getAllByRole('link')).toHaveLength(visibleNodes(PERMISSIONS, []).length);
  });

  it('closes when a section is pressed', async () => {
    draw();
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    await userEvent.click(screen.getByRole('link', { name: 'Overview' }));

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes from its own button', async () => {
    draw();
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    await userEvent.click(screen.getByRole('button', { name: 'Close menu' }));

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('draws nothing where the header leaves no slot', () => {
    draw(false);
    expect(screen.queryByRole('button', { name: 'Open menu' })).toBeNull();
  });
});

describe('every console that hides its sidebar on a phone', () => {
  it.each(['b/[businessId]', 'g/[groupId]', 'n/[networkId]', 'o/[organizationId]'])(
    '%s has the menu',
    (route) => {
      const layout = readFileSync(
        resolve(import.meta.dirname, `../../src/app/(dashboard)/${route}/layout.tsx`),
        'utf8',
      );
      expect(layout).toContain('hidden w-56 shrink-0 md:block');
      expect(layout).toContain('<MobileNav title=');
    },
  );
});
