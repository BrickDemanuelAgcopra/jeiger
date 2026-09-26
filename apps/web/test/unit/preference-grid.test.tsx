/**
 * The notification settings' consent wording (P90e · TASK-090e; PRD §12 q742).
 *
 * `notificationPreferenceAllows` reads `marketingOptIn` for an opt-in family
 * only. So the marketing family draws that switch as the consent it is, the six
 * other families draw no switch that decides nothing, and every value a row
 * does not draw is submitted **as stored**: saving the Events row must not
 * quietly rewrite a column the person never saw.
 *
 * Rendered and read through the form's own `FormData`, because what matters is
 * what the save action receives.
 */

import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATION_CATEGORIES,
  isOptInCategory,
  notificationFamilyChannels,
  type NotificationPreference,
} from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('@/actions/notification.actions', () => ({ saveNotificationPreference: vi.fn() }));

const { PreferenceGrid } = await import('@/components/notifications/preference-grid');

/** Every column on, consent included, so a hidden field's value is visible as `true`. */
const PREFERENCES: readonly NotificationPreference[] = NOTIFICATION_CATEGORIES.map((category) => ({
  category,
  email: true,
  sms: true,
  push: true,
  inbox: true,
  marketingOptIn: category !== 'marketing',
}));

function draw(): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PreferenceGrid preferences={PREFERENCES} csrf="csrf-token" />
    </NextIntlClientProvider>,
  );
}

function formOf(category: string): HTMLFormElement {
  const heading = document.getElementById(`family-${category}`);
  const form = heading?.closest('form');
  if (!(form instanceof HTMLFormElement)) throw new Error(`no form for ${category}`);
  return form;
}

describe('the marketing family is a consent', () => {
  it('draws one consent switch, off as stored, with what it means', () => {
    draw();
    const form = within(formOf('marketing'));
    const consent = form.getByRole('checkbox', { name: 'Send me news and offers from JEIGER' });
    expect(consent).not.toBeChecked();
    expect(form.getByText(/Off until you turn it on/u)).toBeInTheDocument();
    expect(form.getByRole('group', { name: 'Where to send them once you agree' })).toBeVisible();
  });

  it('offers no SMS under the consent, and keeps the stored SMS value', () => {
    draw();
    const form = formOf('marketing');
    expect(within(form).queryByRole('checkbox', { name: 'SMS' })).toBeNull();
    expect(new FormData(form).getAll('sms')).toEqual(['true']);
  });
});

describe.each(NOTIFICATION_CATEGORIES.filter((category) => !isOptInCategory(category)))(
  '%s',
  (category) => {
    it('draws no consent switch, and submits the stored value unchanged', () => {
      draw();
      const form = formOf(category);
      expect(within(form).queryByRole('checkbox', { name: /offers/iu })).toBeNull();
      // Stored `true` here: a row that dropped the field would submit nothing,
      // and one that defaulted it would submit `false`.
      expect(new FormData(form).getAll('marketingOptIn')).toEqual(['true']);
    });

    it('draws a switch for exactly the channels its templates use', () => {
      draw();
      const form = within(formOf(category));
      const drawn = form
        .queryAllByRole('checkbox')
        .map((box) => box.getAttribute('name'))
        .filter((name) => name !== null);
      expect(drawn).toEqual([...notificationFamilyChannels(category)]);
    });
  },
);

describe('the page', () => {
  it('has one form per family', () => {
    draw();
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(
      NOTIFICATION_CATEGORIES.length,
    );
  });
});
