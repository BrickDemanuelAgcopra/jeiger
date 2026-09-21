/**
 * `/me/profile`, `/profiles/:userId` and `/admin/users/:id/badges`, through a
 * real Nest router (`PROF-1`, `PROF-2`, `PROF-5`).
 *
 * What is asserted here is the HTTP boundary the services deliberately do not
 * own:
 *
 * 1. **A refused answer carries per-field errors**, in the one envelope every
 *    JEIGER validation failure uses (PDD §8.3) — so a form attaches "not an
 *    option of this field" to the control that sent it without branching on a
 *    status code. A required field that cannot be *cleared* is a 422 instead,
 *    because the payload was fine and the state refused it.
 * 2. **The country comes from `request.geo`**, never from a query parameter —
 *    the same rule `/profile-fields` states, now on the write path where it
 *    decides what may be *stored*.
 * 3. **An invisible profile is a 404, not a 403.** "There is a profile here you
 *    may not see" is itself a disclosure.
 * 4. **`forbidNonWhitelisted` refuses a key the DTO does not declare**, so a
 *    client cannot set `completionPct` or `datingEnabled` through the profile
 *    editor.
 */

import { Test } from '@nestjs/testing';
import { VersioningType, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';
import { RolesGuard } from '../../../src/modules/config/rbac/roles.guard.js';
import { AdminBadgesController } from '../../../src/modules/profile/badges/admin-badges.controller.js';
import {
  BadgeNotHeldError,
  BadgeService,
} from '../../../src/modules/profile/badges/badge.service.js';
import {
  ProfileValueRejectedError,
  ProfileValueService,
  RequiredFieldError,
} from '../../../src/modules/profile/fields/profile-value.service.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import { ProfileInsightsService } from '../../../src/modules/profile/insights/profile-insights.service.js';
import { MeProfileController } from '../../../src/modules/profile/me-profile.controller.js';
import { ProfileEvents } from '../../../src/modules/profile/profile.events.js';
import {
  ProfileFieldRuleError,
  ProfileNotVisibleError,
  ProfileService,
} from '../../../src/modules/profile/profile.service.js';
import { ProfileStore } from '../../../src/modules/profile/profile.store.js';
import { ProfilesController } from '../../../src/modules/profile/profiles.controller.js';
import { ADMIN, OTHER, USER } from './support/fakes.js';

const AT = '2026-09-09T00:00:00.000Z';

const PROFILE = {
  userId: USER,
  displayName: 'Ada',
  bio: null,
  homeLocationId: null,
  language: null,
  badges: [],
  stats: [],
  datingEnabled: false,
  privacy: { hideGroups: false, hideInterests: false, dmControl: 'anyone', hideStats: false },
  fields: [],
  completion: { pct: 20, elements: [], missingRequired: ['birthdate'] },
  spotifyConnectedAt: null,
  updatedAt: AT,
};

const PREVIEW = {
  userId: USER,
  displayName: 'Ada',
  bio: null,
  homeLocationId: null,
  language: null,
  badges: [],
  stats: [],
  viewerRelation: 'stranger' as const,
  fields: [{ fieldKey: 'occupation', value: 'Engineer' }],
  completionPct: 20,
};

const BADGE = {
  badgeKey: 'elite_gold' as const,
  label: 'Elite',
  status: 'active' as const,
  grantedAt: AT,
  revokedAt: null,
  grantedBy: ADMIN,
  revokedBy: null,
  reason: 'ticket 4471 — Elite cohort',
};

/** What the write path was told the caller's country was. */
const countries: (string | undefined)[] = [];

describe('the profile surfaces', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let geoCountry: string | undefined;

  const profiles = {
    read: vi.fn(async () => PROFILE),
    update: vi.fn(async () => PROFILE),
    recompute: vi.fn(async () => PROFILE.completion),
    preview: vi.fn(async (_viewer: string | null, ownerId: string) => {
      if (ownerId === OTHER) throw new ProfileNotVisibleError();
      return PREVIEW;
    }),
  };

  const values = {
    put: vi.fn(async (actor: { country?: string }, fieldKey: string) => {
      countries.push(actor.country);
      if (fieldKey === 'refused') {
        throw new ProfileValueRejectedError([
          { path: 'fields.refused', code: 'unknown_option', message: 'Not an option.' },
        ]);
      }
      return { value: 'Engineer', visibility: 'public' as const, updatedAt: new Date(AT) };
    }),
    setVisibility: vi.fn(async () => ({
      value: 'Engineer',
      visibility: 'hidden' as const,
      updatedAt: new Date(AT),
    })),
    remove: vi.fn(async (_actor: unknown, fieldKey: string) => {
      if (fieldKey === 'opening_moves') throw new RequiredFieldError(fieldKey);
      return true;
    }),
  };

  const insights = {
    guidance: vi.fn(async () => ({
      available: true,
      tips: [{ area: 'bio', label: 'Bio', text: 'Say what you actually do at weekends.' }],
    })),
    photoInsights: vi.fn(async () => ({ available: false, best: null, notes: [] })),
  };

  const badges = {
    allFor: vi.fn(async () => [BADGE]),
    grant: vi.fn(async () => BADGE),
    revoke: vi.fn(async (_userId: string, badgeKey: string) => {
      if (badgeKey === 'meetup_plus') throw new BadgeNotHeldError(badgeKey);
      return { ...BADGE, status: 'revoked' as const, revokedAt: AT };
    }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [MeProfileController, ProfilesController, AdminBadgesController],
      providers: [
        { provide: ProfileService, useValue: profiles },
        { provide: ProfileValueService, useValue: values },
        { provide: BadgeService, useValue: badges },
        { provide: ProfileStore, useValue: { find: async () => ({ datingEnabled: true }) } },
        { provide: ProfileEvents, useValue: { publish: async () => undefined } },
        /*
         * P84c: `/me/profile/ai-guidance` and `/me/profile/ai-photo-insights`
         * are this module's first `@Requires()` routes, so `RequiresGuard` and
         * its resolver have to be resolvable. The resolver allows, because what
         * this suite is about is the surfaces; whether `photo.insights` gates
         * them is `requires-sweep.e2e.test.ts`'s claim and
         * `profile-insights.test.ts`'s.
         */
        { provide: ProfileInsightsService, useValue: insights },
        {
          provide: EntitlementResolver,
          useValue: { can: async () => ({ allowed: true }) },
        },
      ],
    })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.use(
      (req: { user?: unknown; geo?: { country?: string } }, _res: unknown, next: () => void) => {
        req.user = { id: USER };
        if (geoCountry !== undefined) req.geo = { country: geoCountry };
        next();
      },
    );
    app.useGlobalPipes(createValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.setGlobalPrefix('/api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    countries.length = 0;
    geoCountry = undefined;
    vi.clearAllMocks();
  });

  describe('GET /me/profile', () => {
    it('serves the owner’s own view, completion and all', async () => {
      const response = await request(server).get('/api/v1/me/profile').expect(200);

      expect(response.body).toMatchObject({
        userId: USER,
        displayName: 'Ada',
        completion: { pct: 20, missingRequired: ['birthdate'] },
      });
    });
  });

  describe('PATCH /me/profile', () => {
    it('accepts the columns and the privacy block', async () => {
      await request(server)
        .patch('/api/v1/me/profile')
        .send({ displayName: 'Ada', privacy: { dmControl: 'matches' } })
        .expect(200);

      expect(profiles.update).toHaveBeenCalledWith(
        expect.objectContaining({ userId: USER }),
        expect.objectContaining({ displayName: 'Ada', privacy: { dmControl: 'matches' } }),
      );
    });

    it('refuses a key the editor does not own', async () => {
      // `forbidNonWhitelisted`: a client must not be able to set the computed
      // percentage, or route around `/me/mode/dating`'s verified-phone gate.
      await request(server).patch('/api/v1/me/profile').send({ completionPct: 100 }).expect(400);

      await request(server).patch('/api/v1/me/profile').send({ datingEnabled: true }).expect(400);
    });

    it('turns a configured naming rule into a field error', async () => {
      profiles.update.mockRejectedValueOnce(
        new ProfileFieldRuleError('displayName', 'too_short', 'That name is too short.'),
      );

      const response = await request(server)
        .patch('/api/v1/me/profile')
        .send({ displayName: 'A' })
        .expect(400);

      expect(response.body).toMatchObject({
        fieldErrors: [{ path: 'displayName', code: 'too_short' }],
      });
    });
  });

  describe('PUT /me/profile/fields/:fieldKey', () => {
    it('reads the country the server established, and nothing else', async () => {
      geoCountry = 'DE';

      await request(server)
        .put('/api/v1/me/profile/fields/occupation?country=CA')
        .send({ value: 'Engineer' })
        .expect(200);

      expect(countries).toEqual(['DE']);
    });

    it('answers with the per-field errors when the value does not fit', async () => {
      const response = await request(server)
        .put('/api/v1/me/profile/fields/refused')
        .send({ value: 'nope' })
        .expect(400);

      expect(response.body).toMatchObject({
        code: 'validation_failed',
        fieldErrors: [{ path: 'fields.refused', code: 'unknown_option' }],
      });
    });

    it('requires a value', async () => {
      await request(server).put('/api/v1/me/profile/fields/occupation').send({}).expect(400);
    });

    it('refuses a visibility outside the three the platform has', async () => {
      await request(server)
        .put('/api/v1/me/profile/fields/occupation')
        .send({ value: 'Engineer', visibility: 'friends' })
        .expect(400);
    });
  });

  describe('DELETE /me/profile/fields/:fieldKey', () => {
    it('is a 204 when it removed something, or when there was nothing to remove', async () => {
      await request(server).delete('/api/v1/me/profile/fields/occupation').expect(204);
    });

    it('is a 422 when the field is required while Date Mode is on', async () => {
      const response = await request(server)
        .delete('/api/v1/me/profile/fields/opening_moves')
        .expect(422);

      expect(response.body.message).toMatch(/required while Date Mode is on/u);
    });
  });

  describe('GET /me/profile/preview', () => {
    it('previews as a stranger by default', async () => {
      await request(server).get('/api/v1/me/profile/preview').expect(200);
      expect(profiles.preview).toHaveBeenCalledWith(USER, USER, 'stranger');
    });

    it('takes an audience, and refuses one that is not an audience', async () => {
      await request(server).get('/api/v1/me/profile/preview?as=match').expect(200);
      expect(profiles.preview).toHaveBeenCalledWith(USER, USER, 'match');

      await request(server).get('/api/v1/me/profile/preview?as=friends').expect(400);
    });
  });

  describe('GET /profiles/:userId', () => {
    it('serves what the viewer may see, with no visibility on any answer', async () => {
      const response = await request(server).get(`/api/v1/profiles/${USER}`).expect(200);

      expect(response.body.fields).toEqual([{ fieldKey: 'occupation', value: 'Engineer' }]);
      expect(response.body.viewerRelation).toBe('stranger');
    });

    it('is a 404 when the profile is not visible, never a 403', async () => {
      await request(server).get(`/api/v1/profiles/${OTHER}`).expect(404);
    });
  });

  describe('/admin/users/:userId/badges', () => {
    it('lists every badge ever held', async () => {
      const response = await request(server).get(`/api/v1/admin/users/${USER}/badges`).expect(200);

      expect(response.body).toMatchObject([{ badgeKey: 'elite_gold', reason: expect.any(String) }]);
    });

    it('requires a reason of at least ten characters on a grant', async () => {
      await request(server)
        .post(`/api/v1/admin/users/${USER}/badges`)
        .send({ badgeKey: 'elite_gold' })
        .expect(400);

      await request(server)
        .post(`/api/v1/admin/users/${USER}/badges`)
        .send({ badgeKey: 'elite_gold', reason: 'short' })
        .expect(400);

      await request(server)
        .post(`/api/v1/admin/users/${USER}/badges`)
        .send({ badgeKey: 'elite_gold', reason: 'ticket 4471 — Elite cohort' })
        .expect(201);
    });

    it('refuses a badge the catalogue does not have', async () => {
      await request(server)
        .post(`/api/v1/admin/users/${USER}/badges`)
        .send({ badgeKey: 'rps_champion', reason: 'ticket 4471 — invented' })
        .expect(400);
    });

    it('requires a reason on a revocation too, and 404s a badge not held', async () => {
      await request(server)
        .delete(`/api/v1/admin/users/${USER}/badges/elite_gold`)
        .send({})
        .expect(400);

      await request(server)
        .delete(`/api/v1/admin/users/${USER}/badges/elite_gold`)
        .send({ reason: 'appeal 8871 upheld' })
        .expect(200);

      await request(server)
        .delete(`/api/v1/admin/users/${USER}/badges/meetup_plus`)
        .send({ reason: 'appeal 8871 upheld' })
        .expect(404);
    });
  });
});
