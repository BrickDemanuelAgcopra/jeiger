/**
 * What an upgraded profile shows on the phone's listing screen (TASK-328 ·
 * `PAGE-2`): the web page's rules, read from the same public listing.
 *
 * The API publishes the logo, the slideshow and the call to action only while
 * the owner's plan includes branding, and says which upgrades the page carries
 * (`upgrades`). The phone reads the listing loosely — the projection carries
 * more than the phone's schema names — so every field here is checked for its
 * shape, and anything unreadable is simply not drawn. Nothing is inferred: a
 * listing with no `upgrades` in its answer shows none.
 */

import { BUSINESS_ACTIONS, type BusinessAction } from '@jeiger/contracts';

/** The listing's own button: one of the page's actions, reworded by the business. */
export interface ProfileCta {
  readonly action: BusinessAction;
  readonly label: string;
}

export interface ProfileOwner {
  readonly name: string;
  readonly role: string | null;
  readonly bio: string | null;
}

export interface ProfileUpgradesView {
  readonly logoMediaId: string | null;
  /** The slideshow, in the owner's order: pictures, and at most one video. */
  readonly slideshowMediaIds: readonly string[];
  /**
   * The custom call to action as the listing stores it. Whether it is drawn is
   * `resolveCustomCta`'s to say, against what this listing can offer.
   */
  readonly cta: ProfileCta | null;
  readonly highlights: readonly string[];
  readonly owner: ProfileOwner | null;
  /** The listing holds a Verified License badge. */
  readonly licensed: boolean;
}

export const NO_PROFILE_UPGRADES: ProfileUpgradesView = {
  logoMediaId: null,
  slideshowMediaIds: [],
  cta: null,
  highlights: [],
  owner: null,
  licensed: false,
};

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : [];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** A stored button the phone can read: a known action and something to say. */
function ctaOf(value: unknown): ProfileCta | null {
  const row = record(value);
  if (row === null) return null;
  const action = BUSINESS_ACTIONS.find((known) => known === row['action']);
  const label = text(row['label']);
  return action === undefined || label === null ? null : { action, label };
}

export function profileUpgradesOf(listing: unknown): ProfileUpgradesView {
  const row = record(listing);
  if (row === null) return NO_PROFILE_UPGRADES;
  const upgrades = record(row['upgrades']);
  const branding = upgrades?.['branding'] === true;
  const owner = branding ? record(row['meetTheOwner']) : null;
  const ownerName = owner === null ? null : text(owner['name']);

  return {
    logoMediaId: branding ? text(row['logoMediaId']) : null,
    slideshowMediaIds: branding ? strings(row['slideshowMediaIds']) : [],
    cta: branding ? ctaOf(row['cta']) : null,
    highlights: upgrades?.['highlights'] === true ? strings(row['highlights']) : [],
    owner:
      owner === null || ownerName === null
        ? null
        : { name: ownerName, role: text(owner['role']), bio: text(owner['bio']) },
    licensed: strings(row['badges']).includes('verified_license'),
  };
}

/** Whether the screen has anything of an upgraded profile to draw. */
export function hasProfileUpgrades(view: ProfileUpgradesView): boolean {
  return (
    view.logoMediaId !== null ||
    view.slideshowMediaIds.length > 0 ||
    view.highlights.length > 0 ||
    view.owner !== null ||
    view.licensed
  );
}
