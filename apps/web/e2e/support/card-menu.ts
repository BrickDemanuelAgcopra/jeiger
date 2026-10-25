/**
 * The product card's Create Event submenu (PRD §12 q1290): the meatball menu's
 * **Create Event** opens **Create Meetup Event** and **Set Up a Date**.
 *
 * Opened with ArrowRight on its trigger — the keyboard path, and one that does
 * not depend on where the pointer happens to rest (Radix opens a submenu on
 * pointer movement too, which a test cannot rely on).
 */

import type { Page } from '@playwright/test';

/** With the card's menu open, open its Create Event submenu. */
export async function openCreateEvent(page: Page): Promise<void> {
  await page.getByRole('menuitem', { name: /^Create Event/u }).press('ArrowRight');
}

/** With the card's menu open, press one of Create Event's children. */
export async function pickCreateEvent(
  page: Page,
  entry: 'Create Meetup Event' | 'Set Up a Date',
): Promise<void> {
  await openCreateEvent(page);
  await page.getByRole('menuitem', { name: new RegExp(`^${entry}`, 'u') }).click();
}
