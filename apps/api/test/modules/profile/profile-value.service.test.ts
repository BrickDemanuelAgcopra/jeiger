/**
 * `ProfileValueService` — the three things the pure validator cannot know, and
 * the two write rules that are the service's own (`PROF-2`, `PROF-3`, `PROF-5`).
 *
 * The per-type validation is asserted where it lives, in
 * `packages/contracts/test/profile-values.test.ts`. What is asserted here is
 * the wiring the service is entirely made of:
 *
 * - the catalogue's option keys come from `CatalogService`, which this module
 *   reaches through the interface `modules/taxonomy` exports;
 * - the account's own media ids come from `MEDIA_LOOKUP`, and only for the one
 *   field type that can carry one;
 * - the text and number bounds come from `config`, not from a constant;
 * - a first write takes the field's catalogued visibility (which is `hidden`
 *   for all four sensitive fields), and a later write keeps what is stored;
 * - requiredness binds on **clearing**, while Date Mode is on.
 */

import { describe, expect, it } from 'vitest';

import {
  ProfileValueRejectedError,
  ProfileValueService,
  RequiredFieldError,
} from '../../../src/modules/profile/fields/profile-value.service.js';
import {
  CATALOGUE,
  FakeFieldService,
  FakeProfileStore,
  MEDIA,
  USER,
  fakeCatalogs,
  fakeConfig,
  fakeMedia,
} from './support/fakes.js';

const CATALOGS = {
  interests: ['climbing', 'pottery'],
  prompts: ['ideal_sunday'],
  photo_prompts: ['pet'],
  opening_moves: ['best_meal'],
};

function build(
  options: {
    store?: FakeProfileStore;
    media?: { images?: number; ids?: string[] };
    config?: Record<string, unknown>;
  } = {},
) {
  const store = options.store ?? new FakeProfileStore();
  const media = fakeMedia(options.media ?? {});
  const service = new ProfileValueService(
    new FakeFieldService() as never,
    fakeCatalogs(CATALOGS),
    store as never,
    fakeConfig((options.config ?? {}) as never),
    media,
  );
  return { store, service, media };
}

const actor = { userId: USER, country: 'DE', datingEnabled: false };

describe('the catalogue’s options', () => {
  it('accepts a key the content catalogue holds and refuses one it does not', async () => {
    const { service } = build();

    await expect(service.put(actor, 'interests', { value: ['climbing'] })).resolves.toBeDefined();
    await expect(service.put(actor, 'interests', { value: ['fencing'] })).rejects.toBeInstanceOf(
      ProfileValueRejectedError,
    );
  });

  it('reads the catalogue named on the field, not one chosen here', async () => {
    // `favourite_interest` and `interests` are backed by the *same* catalogue —
    // it is one of them, singled out — so a service that guessed the catalogue
    // from the field key would break on this pair.
    const { service } = build();
    await expect(
      service.put(actor, 'favourite_interest', { value: 'pottery' }),
    ).resolves.toBeDefined();
  });
});

describe('media ownership', () => {
  it('accepts a photo prompt pointing at the account’s own photo', async () => {
    const { service } = build({ media: { ids: [MEDIA] } });

    await expect(
      service.put(actor, 'photo_prompts', { value: [{ prompt: 'pet', mediaId: MEDIA }] }),
    ).resolves.toBeDefined();
  });

  it('refuses one pointing anywhere else', async () => {
    const { service } = build({ media: { ids: [] } });

    await expect(
      service.put(actor, 'photo_prompts', { value: [{ prompt: 'pet', mediaId: MEDIA }] }),
    ).rejects.toBeInstanceOf(ProfileValueRejectedError);
  });

  it('does not ask the media module about a field that cannot carry an id', async () => {
    // Every other field would pay for a query whose answer it cannot use.
    const { service, media } = build();

    await service.put(actor, 'interests', { value: ['climbing'] });
    expect(
      (media as unknown as { profileMediaIds: { mock: { calls: unknown[] } } }).profileMediaIds.mock
        .calls,
    ).toHaveLength(0);
  });
});

describe('the configured bounds', () => {
  it('applies `profile.field_text_max_length` rather than a constant', async () => {
    const long = 'x'.repeat(201);

    await expect(build().service.put(actor, 'occupation', { value: long })).rejects.toBeInstanceOf(
      ProfileValueRejectedError,
    );

    await expect(
      build({ config: { 'profile.field_text_max_length': 500 } }).service.put(actor, 'occupation', {
        value: long,
      }),
    ).resolves.toBeDefined();
  });

  it('applies `profile.field_number_range` to a numeric field', async () => {
    const { service } = build({ config: { 'profile.field_number_range': { min: 100, max: 200 } } });

    await expect(service.put(actor, 'height', { value: 178 })).resolves.toBeDefined();
    await expect(service.put(actor, 'height', { value: 250 })).rejects.toBeInstanceOf(
      ProfileValueRejectedError,
    );
  });
});

describe('visibility on write', () => {
  it('takes the field’s catalogued default on a first write', async () => {
    const { store, service } = build();

    await service.put(actor, 'occupation', { value: 'Engineer' });
    expect((await store.values(USER))[0]?.['visibility']).toBe('public');
  });

  it('is `hidden` for a sensitive field, so answering it does not publish it', async () => {
    // `ethnicity` is an inline field whose options ship empty (ADR-023: no
    // document enumerates one), so the test writes the options an administrator
    // would — which is also what makes the assertion about *visibility* rather
    // than about the option list.
    const store = new FakeProfileStore();
    const catalogue = CATALOGUE.map((field) => {
      if (field.key !== 'ethnicity') return field;
      return Object.assign({}, field, {
        options: { source: 'inline' as const, options: [{ key: 'a', label: 'A', position: 0 }] },
      });
    });
    const service = new ProfileValueService(
      new FakeFieldService(catalogue) as never,
      fakeCatalogs(CATALOGS),
      store as never,
      fakeConfig(),
      fakeMedia(),
    );

    await service.put(actor, 'ethnicity', { value: ['a'] });
    // The field ships `visibilityDefault: 'hidden'` because it is one of the
    // four sensitive keys — derived, so a row cannot opt out of it.
    expect((await store.values(USER))[0]?.['visibility']).toBe('hidden');
  });

  it('keeps what is stored when a later write names nothing', async () => {
    const { store, service } = build();

    await service.put(actor, 'occupation', { value: 'Engineer', visibility: 'matches' });
    await service.put(actor, 'occupation', { value: 'Architect' });

    const [row] = await store.values(USER);
    expect(row?.['visibility']).toBe('matches');
    expect(row?.['value']).toBe('Architect');
  });

  it('changes only the visibility when asked to', async () => {
    const { store, service } = build();
    await service.put(actor, 'occupation', { value: 'Engineer' });

    await service.setVisibility(actor, 'occupation', 'hidden');

    const [row] = await store.values(USER);
    expect(row).toMatchObject({ visibility: 'hidden', value: 'Engineer' });
  });

  it('refuses to change the visibility of an answer that does not exist', async () => {
    const { service } = build();
    await expect(service.setVisibility(actor, 'occupation', 'hidden')).rejects.toThrow(
      /No profile field|occupation/u,
    );
  });
});

describe('one row per field', () => {
  it('re-answering replaces rather than accumulating', async () => {
    const { store, service } = build();

    await service.put(actor, 'interests', { value: ['climbing'] });
    await service.put(actor, 'interests', { value: ['pottery'] });

    const rows = await store.values(USER);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['value']).toEqual(['pottery']);
  });
});

describe('requiredness', () => {
  it('does not block a first write to an empty profile', async () => {
    // The reason it is enforced on delete rather than on write: an empty
    // profile has no required answers, so a validator that demanded them would
    // refuse the first edit of every new account.
    const { service } = build();
    const dating = { ...actor, datingEnabled: true };

    await expect(service.put(dating, 'occupation', { value: 'Engineer' })).resolves.toBeDefined();
  });

  it('refuses to clear `birthdate` while Date Mode is on', async () => {
    const { service } = build();
    const dating = { ...actor, datingEnabled: true };

    await service.put(dating, 'birthdate', { value: '1994-03-17' });
    await expect(service.remove(dating, 'birthdate')).rejects.toBeInstanceOf(RequiredFieldError);
  });

  it('allows it with Date Mode off', async () => {
    const { service } = build();
    await service.put(actor, 'birthdate', { value: '1994-03-17' });

    await expect(service.remove(actor, 'birthdate')).resolves.toBe(true);
  });

  it('reports `false` for a removal that had nothing to remove', async () => {
    const { service } = build();
    await expect(service.remove(actor, 'occupation')).resolves.toBe(false);
  });
});

describe('sensitive keys', () => {
  it('are derived from the key rather than asked of the row', () => {
    const { service } = build();
    expect(service.isSensitive('ethnicity')).toBe(true);
    expect(service.isSensitive('occupation')).toBe(false);
  });
});
