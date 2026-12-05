/**
 * The product card's Create Event submenu (PRD §12 q1290): the meatball menu's
 * **Create Event** opens **Create Meetup Event** and **Set Up a Date**.
 *
 * Opened with ArrowRight on its trigger — the keyboard path, and one that does
 * not depend on where the pointer happens to rest (Radix opens a submenu on
 * pointer movement too, which a test cannot rely on).
 */

import { expect, type Page } from '@playwright/test';

import { untilDecided } from './fixtures';

/** With the card's menu open, open its Create Event submenu. */
export async function openCreateEvent(page: Page): Promise<void> {
  await page.getByRole('menuitem', { name: /^Create Event/u }).press('ArrowRight');
}

/**
 * With the card's menu open, press one of Create Event's children — by keyboard
 * too: the child re-renders while Radix animates the submenu in, and a pointer
 * click races that animation (seen since TASK-086c, `meetup-create-e2e.spec.ts`).
 * So the child is focused, not clicked, and Enter selects it.
 */
export async function pickCreateEvent(
  page: Page,
  entry: 'Create Meetup Event' | 'Set Up a Date',
): Promise<void> {
  await openCreateEvent(page);
  const child = page.getByRole('menuitem', { name: new RegExp(`^${entry}`, 'u') });
  await child.focus();
  await expect(child).toBeFocused();
  await page.keyboard.press('Enter');
}

/**
 * From the home page, open a product card's Create Event ▸ `entry` once the
 * viewer's grants are decided afresh (`untilDecided`), then press it. For a
 * spec that grants Date access and then expects the entry at once.
 *
 * "Decided" is the entry drawn **and not disabled**: since q1254 (TASK-200) a
 * child `can()` refuses outright is drawn with its reason, so being visible no
 * longer means it may be pressed.
 */
export async function pickFromCardOnceDecided(
  page: Page,
  productName: string,
  entry: 'Create Meetup Event' | 'Set Up a Date',
): Promise<void> {
  const child = page.getByRole('menuitem', { name: new RegExp(`^${entry}`, 'u') });
  await untilDecided(async () => {
    await page.goto('/');
    const card = page.getByRole('article').filter({ hasText: productName }).first();
    await card.getByRole('button', { name: `More actions for ${productName}` }).click();
    await openCreateEvent(page);
    await expect(child).toBeVisible({ timeout: 5_000 });
    await expect(child).not.toHaveAttribute('aria-disabled', 'true', { timeout: 5_000 });
  });
  await child.focus();
  await expect(child).toBeFocused();
  await page.keyboard.press('Enter');
}

/**
 * From `/events/new?draft=`, make the event and land on its edit page —
 * TASK-258/259 (`EVT-24`): a Meetup draft opens Create Meetup Event's own
 * screen and a Date draft Set Up a Date's (each filled with the least it needs;
 * the Date leaves who pays to the next step, as before), anything else the
 * title-only step.
 */
export async function continueFromDraft(page: Page, title: string): Promise<void> {
  const meetup = page.getByRole('form', { name: 'Create a Meetup' });
  const date = page.getByRole('form', { name: 'Set up a date' });
  const plain = page.getByLabel('Title', { exact: true });
  await expect(meetup.or(date).or(plain).first()).toBeVisible({ timeout: 30_000 });
  const day = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  if (await meetup.isVisible()) {
    await meetup.getByLabel('Meetup name').fill(title);
    await meetup.getByLabel('Date', { exact: true }).fill(day);
    await meetup.getByLabel('Start time').fill('18:00');
    await meetup.getByRole('button', { name: 'Create the Meetup' }).click();
  } else if (await date.isVisible()) {
    await date.getByLabel('The plan').fill(title);
    await date.getByLabel('Date', { exact: true }).fill(day);
    await date.getByLabel('Start time').fill('19:00');
    await date.getByLabel('Decide on the next step').check();
    await date.getByRole('button', { name: 'Set up the date' }).click();
  } else {
    await plain.fill(title);
    await page.getByRole('button', { name: 'Continue' }).click();
  }
}
