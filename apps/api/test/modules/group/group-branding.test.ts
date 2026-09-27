/* oxlint-disable no-await-in-loop -- each case runs in turn against one fake. */
/**
 * A group's branding and its sponsor consoles (P82 · `PAGE-1`, §25 rows 4-5).
 *
 * - `GroupBrandingService`: the logo must be one of the group's own photos, the
 *   website passes `sponsor.url_policy`, only the fields sent are written, and
 *   every write announces `branding` for the index.
 * - `GroupUpgradesService`: asks `can()` on the primary organizer's plan with
 *   the `organizer` audience, holds nothing for an organizer-less group, and
 *   never throws.
 * - The two controllers: argument shaping (`?? null` for optional fields, the
 *   `group` scope, queue defaults) and the belongs-to check before a write.
 */

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AdminSponsorsController } from '../../../src/modules/group/sponsors/admin-sponsors.controller.js';
import { GroupBrandingController } from '../../../src/modules/group/sponsors/group-branding.controller.js';
import { GroupBrandingService } from '../../../src/modules/group/sponsors/group-branding.service.js';
import { GroupUpgradesService } from '../../../src/modules/group/sponsors/group-upgrades.service.js';
import type { SponsorRow } from '../../../src/modules/group/sponsors/sponsor.entity.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { GROUP, ORGANIZER, fakeConfig, fakeEvents, groupRow } from './support/group-fakes.js';

const LOGO = 'ffffffff-0000-4000-8000-000000000002';
const SPONSOR = 'ffffffff-0000-4000-8000-000000000001';
const principal = { id: ORGANIZER } as Principal;

function brandingService(row = groupRow(), owned: string[] = [LOGO]) {
  const groups = {
    findById: vi.fn(async () => row),
    update: vi.fn(async () => row),
  };
  const events = fakeEvents();
  const media = { mediaIdsFor: vi.fn(async () => owned) };
  const service = new GroupBrandingService(
    groups as never,
    fakeConfig({
      'sponsor.url_policy': { allowedSchemes: ['https'], blockedHosts: ['bad.test'] },
    }),
    events as never,
    media as never,
  );
  return { service, groups, events, media };
}

describe('GroupBrandingService', () => {
  it('is a 404 for a group that is not there', async () => {
    const { service } = brandingService(null as never);
    await expect(service.set(GROUP, {}, ORGANIZER)).rejects.toThrow(NotFoundException);
    await expect(service.read(GROUP)).rejects.toThrow(NotFoundException);
  });

  it('refuses a logo that is not one of this group’s photos', async () => {
    const { service, media } = brandingService(groupRow(), []);
    await expect(service.set(GROUP, { logoMediaId: LOGO }, ORGANIZER)).rejects.toThrow(
      BadRequestException,
    );
    expect(media.mediaIdsFor).toHaveBeenCalledWith('group', GROUP, 'image');
  });

  it('refuses a website the policy blocks', async () => {
    const { service } = brandingService();
    const refusal = await service
      .set(GROUP, { websiteUrl: 'https://bad.test/' }, ORGANIZER)
      .catch((error: unknown) => error);
    expect((refusal as BadRequestException).getResponse()).toMatchObject({
      fieldErrors: [{ path: 'websiteUrl', code: 'url_not_allowed' }],
    });
  });

  it('writes only what was sent, announces it, and answers the page', async () => {
    const row = groupRow({ logoMediaId: LOGO, websiteUrl: 'https://ok.test/' } as never);
    const { service, groups, events, media } = brandingService(row);

    expect(
      await service.set(GROUP, { logoMediaId: LOGO, websiteUrl: 'https://ok.test/' }, ORGANIZER),
    ).toEqual({ logoMediaId: LOGO, websiteUrl: 'https://ok.test/' });
    await service.set(GROUP, {}, ORGANIZER);
    await service.set(GROUP, { logoMediaId: null, websiteUrl: null }, ORGANIZER);

    expect(groups.update.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { logoMediaId: LOGO, websiteUrl: 'https://ok.test/' },
      {},
      { logoMediaId: null, websiteUrl: null },
    ]);
    // A null clears without a lookup; only a real id is checked.
    expect(media.mediaIdsFor).toHaveBeenCalledTimes(1);
    expect(events.updated).toHaveBeenCalledWith({
      groupId: GROUP,
      change: 'branding',
      actorId: ORGANIZER,
    });
  });

  it('clears both columns and announces it', async () => {
    const { service, groups, events } = brandingService();
    await service.clear(GROUP, ORGANIZER);
    expect(groups.update).toHaveBeenCalledWith(GROUP, { logoMediaId: null, websiteUrl: null });
    expect(events.updated).toHaveBeenCalledTimes(1);
  });
});

describe('GroupUpgradesService', () => {
  const rbac = { rolesOf: vi.fn(async () => ['organizer']) };

  it('holds nothing for a group with no primary organizer', async () => {
    const resolver = { can: vi.fn() };
    const service = new GroupUpgradesService(resolver as never, rbac as never);
    expect(await service.upgradesFor(groupRow({ primaryOrganizerId: null }))).toEqual({
      branding: false,
      sponsors: false,
    });
    expect(resolver.can).not.toHaveBeenCalled();
  });

  it('asks each key on the organizer plan, consuming nothing', async () => {
    const resolver = {
      can: vi.fn(async (_context: unknown, key: string) => ({ allowed: key === 'branding' })),
    };
    const service = new GroupUpgradesService(resolver as never, rbac as never);

    expect(await service.upgradesFor(groupRow())).toEqual({ branding: true, sponsors: false });
    expect(resolver.can).toHaveBeenCalledWith(
      { userId: ORGANIZER, audience: 'organizer', roles: ['organizer'] },
      'branding',
      { consume: false },
    );
  });

  it('renders nothing when the answer cannot be had', async () => {
    for (const failure of [new Error('down'), 'not an error']) {
      const resolver = {
        can: vi.fn(async () => {
          throw failure;
        }),
      };
      const service = new GroupUpgradesService(resolver as never, rbac as never);
      expect(await service.upgradesFor(groupRow())).toEqual({ branding: false, sponsors: false });
    }
  });

  it('shows the branding columns only while branding is held', () => {
    const service = new GroupUpgradesService({} as never, rbac as never);
    const row = groupRow({ logoMediaId: LOGO, websiteUrl: 'https://ok.test/' } as never);
    expect(service.brandingFor(row, { branding: true, sponsors: false })).toEqual({
      logoMediaId: LOGO,
      websiteUrl: 'https://ok.test/',
    });
    expect(service.brandingFor(row, { branding: false, sponsors: true })).toEqual({
      logoMediaId: null,
      websiteUrl: null,
    });
  });
});

function sponsorRow(): SponsorRow {
  return {
    id: SPONSOR,
    scope: 'group',
    scopeId: GROUP,
    name: 'Acme',
    logoMediaId: LOGO,
    url: null,
    description: null,
    position: 0,
    status: 'pending',
    decisionNote: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
  } as SponsorRow;
}

function sponsorsFake() {
  return {
    listForOwner: vi.fn(async () => [sponsorRow()]),
    create: vi.fn(async () => sponsorRow()),
    reorder: vi.fn(async () => undefined),
    assertBelongsTo: vi.fn(async () => undefined),
    update: vi.fn(async () => sponsorRow()),
    decide: vi.fn(async () => sponsorRow()),
    listForReview: vi.fn(async () => ({ items: [sponsorRow()], total: 1 })),
  };
}

describe('GroupBrandingController', () => {
  it('sets and clears branding as the caller', async () => {
    const branding = {
      set: vi.fn(async () => ({ logoMediaId: null, websiteUrl: null })),
      clear: vi.fn(),
    };
    const controller = new GroupBrandingController(branding as never, sponsorsFake() as never);
    await controller.setBranding(GROUP, principal, { logoMediaId: LOGO } as never);
    await controller.clearBranding(GROUP, principal);
    expect(branding.set).toHaveBeenCalledWith(GROUP, { logoMediaId: LOGO }, ORGANIZER);
    expect(branding.clear).toHaveBeenCalledWith(GROUP, ORGANIZER);
  });

  it('lists, adds, reorders, edits and removes the group’s sponsors', async () => {
    const sponsors = sponsorsFake();
    const controller = new GroupBrandingController({} as never, sponsors as never);

    expect((await controller.listSponsors(GROUP)).items[0]?.id).toBe(SPONSOR);
    expect(
      (await controller.addSponsor(GROUP, principal, { name: 'Acme', logoMediaId: LOGO } as never))
        .id,
    ).toBe(SPONSOR);
    await controller.addSponsor(GROUP, principal, {
      name: 'Acme',
      logoMediaId: LOGO,
      url: 'https://acme.test/',
      description: 'd',
    } as never);
    await controller.reorderSponsors(GROUP, { ids: [SPONSOR] } as never);
    await controller.updateSponsor(GROUP, SPONSOR, { name: 'A', logoMediaId: LOGO } as never);
    await controller.removeSponsor(GROUP, SPONSOR, principal);

    expect(sponsors.create.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      { name: 'Acme', logoMediaId: LOGO, url: null, description: null },
      { name: 'Acme', logoMediaId: LOGO, url: 'https://acme.test/', description: 'd' },
    ]);
    expect(sponsors.reorder).toHaveBeenCalledWith('group', GROUP, [SPONSOR]);
    expect(sponsors.assertBelongsTo).toHaveBeenCalledTimes(2);
    expect(sponsors.assertBelongsTo).toHaveBeenCalledWith(SPONSOR, 'group', GROUP);
    expect(sponsors.update).toHaveBeenCalledWith(SPONSOR, {
      name: 'A',
      logoMediaId: LOGO,
      url: null,
      description: null,
    });
    expect(sponsors.decide).toHaveBeenCalledWith(SPONSOR, 'removed', null, ORGANIZER);
  });
});

describe('AdminSponsorsController', () => {
  it('defaults the queue to pending, twenty from the start', async () => {
    const sponsors = sponsorsFake();
    const controller = new AdminSponsorsController(sponsors as never);

    expect((await controller.queue({} as never)).total).toBe(1);
    await controller.queue({ status: 'approved', limit: 5, offset: 10 } as never);
    expect(sponsors.listForReview.mock.calls).toEqual([
      ['pending', { limit: 20, offset: 0 }],
      ['approved', { limit: 5, offset: 10 }],
    ]);
  });

  it('decides with the note or null', async () => {
    const sponsors = sponsorsFake();
    const controller = new AdminSponsorsController(sponsors as never);
    await controller.decide(SPONSOR, principal, { status: 'approved' } as never);
    await controller.decide(SPONSOR, principal, { status: 'rejected', note: 'no' } as never);
    expect(sponsors.decide.mock.calls).toEqual([
      [SPONSOR, 'approved', null, ORGANIZER],
      [SPONSOR, 'rejected', 'no', ORGANIZER],
    ]);
  });
});
