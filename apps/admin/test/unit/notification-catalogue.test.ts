/**
 * The notification catalogue, as the console reads it (`NOT-1`).
 *
 * The catalogue is the source of truth and the table is an overlay, which is
 * the property every screen in this section depends on: a trigger a deploy
 * added but a seed has not reached must be *visible*, at its default, rather
 * than invisible until somebody notices nothing was sent.
 */

import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_TEMPLATES,
  type NotificationCategory,
} from '@jeiger/contracts';

import {
  byAddress,
  categoriesInOrder,
  templatesInCategory,
  TRIGGERS,
  type AdminTemplate,
} from '../../src/lib/notification-catalogue';

function template(overrides: Partial<AdminTemplate>): AdminTemplate {
  return {
    key: 'account.registration',
    channel: 'email',
    locale: 'en',
    category: 'account',
    description: '',
    source: '',
    transactional: true,
    placeholder: false,
    variables: [],
    subject: '',
    body: '',
    deepLinkTpl: null,
    enabled: true,
    sender: null,
    delayPolicy: null,
    audienceRule: null,
    frequencyCap: null,
    throttle: null,
    version: 1,
    stored: true,
    updatedBy: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('TRIGGERS', () => {
  it('is the contract’s catalogue, not a copy of it', () => {
    expect(TRIGGERS).toBe(NOTIFICATION_TEMPLATES);
  });

  it('has triggers to show', () => {
    // A catalogue that silently became empty would make every screen in this
    // section render "no triggers", which reads as a broken console.
    expect(TRIGGERS.length).toBeGreaterThan(10);
  });
});

describe('categoriesInOrder', () => {
  it('lists only families that actually have a trigger', () => {
    const listed = categoriesInOrder();

    for (const category of listed) {
      expect(templatesInCategory(category).length).toBeGreaterThan(0);
    }
  });

  it('is a subset of the catalogued categories', () => {
    for (const category of categoriesInOrder()) {
      expect(NOTIFICATION_CATEGORIES as readonly NotificationCategory[]).toContain(category);
    }
  });

  it('de-duplicates, so a family with nine triggers is one heading', () => {
    const listed = categoriesInOrder();
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('puts the account family first, which is the catalogue’s own order', () => {
    // Also the family that matters most on the screen: it is the only
    // transactional one, and it ignores the recipient's preference.
    expect(categoriesInOrder()[0]).toBe('account');
  });

  it('covers every trigger between them', () => {
    const covered = categoriesInOrder().flatMap((category) => [...templatesInCategory(category)]);
    expect(covered).toHaveLength(TRIGGERS.length);
  });
});

describe('byAddress', () => {
  it('keys on all three parts, because a translation is a different row', () => {
    const map = byAddress([
      template({ locale: 'en', subject: 'English' }),
      template({ locale: 'de', subject: 'Deutsch' }),
    ]);

    expect(map.get('account.registration:email:en')?.subject).toBe('English');
    expect(map.get('account.registration:email:de')?.subject).toBe('Deutsch');
  });

  it('keeps one channel apart from another', () => {
    const map = byAddress([
      template({ channel: 'email' }),
      template({ channel: 'inbox', version: 7 }),
    ]);

    expect(map.get('account.registration:inbox:en')?.version).toBe(7);
    expect(map.get('account.registration:email:en')?.version).toBe(1);
  });

  it('answers undefined for an address with no row, which is not the same as off', () => {
    /*
     * The distinction the whole editor rests on: `stored: false` means nobody
     * has written copy, and `enabled: false` means somebody decided not to
     * send. A lookup that invented a row would collapse the two.
     */
    expect(byAddress([]).get('account.registration:sms:en')).toBeUndefined();
  });
});
