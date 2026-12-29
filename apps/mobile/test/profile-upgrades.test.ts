/**
 * An upgraded profile on the phone (TASK-328 · `PAGE-2`): what the listing's
 * own answer lets the screen draw, and nothing it does not say.
 */

import { licenceRows } from '@/components/ProfileUpgrades';
import { NO_PROFILE_UPGRADES, hasProfileUpgrades, profileUpgradesOf } from '@/lib/profile-upgrades';

const LOGO = 'aaaaaaaa-0000-4000-8000-000000000001';
const SLIDES = ['aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000003'];

const UPGRADED = {
  id: 'listing',
  upgrades: { branding: true, highlights: true, verifiedLicense: true, portfolio: false },
  logoMediaId: LOGO,
  slideshowMediaIds: SLIDES,
  highlights: ['family_owned', 'open_late'],
  meetTheOwner: { name: ' Ana Reyes ', role: 'Chef', bio: null },
  badges: ['claimed', 'verified_license'],
};

describe('profileUpgradesOf', () => {
  it('reads everything an upgraded listing carries', () => {
    expect(profileUpgradesOf(UPGRADED)).toEqual({
      logoMediaId: LOGO,
      slideshowMediaIds: SLIDES,
      cta: null,
      highlights: ['family_owned', 'open_late'],
      owner: { name: 'Ana Reyes', role: 'Chef', bio: null },
      licensed: true,
    });
    expect(hasProfileUpgrades(profileUpgradesOf(UPGRADED))).toBe(true);
  });

  it('draws branding only while the plan includes it, whatever the row still holds', () => {
    const lapsed = profileUpgradesOf({
      ...UPGRADED,
      upgrades: { branding: false, highlights: false },
      badges: [],
    });
    expect(lapsed).toEqual(NO_PROFILE_UPGRADES);
    expect(hasProfileUpgrades(lapsed)).toBe(false);
  });

  it('judges highlights and the licence badge on their own', () => {
    const view = profileUpgradesOf({
      ...UPGRADED,
      upgrades: { branding: false, highlights: true },
    });
    expect(view.logoMediaId).toBeNull();
    expect(view.owner).toBeNull();
    expect(view.highlights).toEqual(['family_owned', 'open_late']);
    expect(view.licensed).toBe(true);
  });

  it('shows nothing for an answer it cannot read, and never throws', () => {
    for (const odd of [null, undefined, 'listing', 7, [], { upgrades: 'yes' }, { badges: 'x' }]) {
      expect(profileUpgradesOf(odd)).toEqual(NO_PROFILE_UPGRADES);
    }
    const partly = profileUpgradesOf({
      upgrades: { branding: true, highlights: true },
      logoMediaId: 42,
      slideshowMediaIds: [SLIDES[0], null, 3, ''],
      highlights: 'family_owned',
      meetTheOwner: { name: '   ' },
    });
    expect(partly).toEqual({ ...NO_PROFILE_UPGRADES, slideshowMediaIds: [SLIDES[0]] });
  });
});

describe('the listing’s own button', () => {
  it('is read only with branding, as a known action and something to say', () => {
    const stored = { ...UPGRADED, cta: { action: 'book', label: '  Book a free survey ' } };
    expect(profileUpgradesOf(stored).cta).toEqual({ action: 'book', label: 'Book a free survey' });
    expect(
      profileUpgradesOf({ ...stored, upgrades: { branding: false, highlights: true } }).cta,
    ).toBeNull();
    // It names one of the page's actions and never an address.
    for (const odd of [
      null,
      'book',
      { action: 'open_url', label: 'Visit' },
      { action: 'book', label: '   ' },
      { action: 'book' },
      { label: 'Book', url: 'https://elsewhere.test' },
    ]) {
      expect(profileUpgradesOf({ ...UPGRADED, cta: odd }).cta).toBeNull();
    }
  });
});

describe('licenceRows', () => {
  it('lists what was given and leaves out what was not', () => {
    expect(
      licenceRows({
        trade: 'Electrician',
        issuingAuthority: 'State Board',
        region: 'California',
        number: null,
        expiresAt: '2027-06-01T23:59:59.000Z',
        verifiedAt: '2026-06-01T00:00:00.000Z',
      }),
    ).toEqual([
      ['Licensed for', 'Electrician'],
      ['Issued by', 'State Board'],
      ['Valid in', 'California'],
      ['Expires', '2027-06-01'],
    ]);
  });
});
