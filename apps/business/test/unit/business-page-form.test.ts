import { describe, expect, it } from 'vitest';
import { CUSTOM_CTA_ACTIONS } from '@jeiger/contracts';

import enMessages from '../../messages/en.json' with { type: 'json' };
import esMessages from '../../messages/es.json' with { type: 'json' };

import {
  AlbumWriteSchema,
  GroupBrandingWriteSchema,
  PageBrandingWriteSchema,
  PostWriteSchema,
  SponsorWriteSchema,
  instantFromLocal,
  localFromInstant,
  movedByOne,
  parseAlbumForm,
  parseBrandingForm,
  parseGroupBrandingForm,
  parsePostForm,
  parseSponsorForm,
  slideshowVideoOf,
  slideshowWithVideo,
} from '@/lib/business-page-form';
import { NAV_NODES } from '@/lib/nav';
import { GROUP_NAV } from '@/lib/group-nav';

function form(entries: readonly (readonly [string, string])[]): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

describe('a schedule is a wall clock in the listing’s timezone', () => {
  /*
   * The P54 rule, and the bug it prevents: `new Date('2026-09-20T18:00')`
   * resolves in whatever zone the *server* runs in, which is UTC in every
   * deployment and is nobody's evening.
   */
  it('resolves a wall clock in the place’s zone, not the server’s', () => {
    const tokyo = instantFromLocal('2026-09-20T18:00', 'Asia/Tokyo');
    const london = instantFromLocal('2026-09-20T18:00', 'Europe/London');

    expect(tokyo?.toISOString()).toBe('2026-09-20T09:00:00.000Z');
    expect(london?.toISOString()).toBe('2026-09-20T17:00:00.000Z');
  });

  it('falls back to UTC for a listing with no timezone', () => {
    expect(instantFromLocal('2026-09-20T18:00', null)?.toISOString()).toBe(
      '2026-09-20T18:00:00.000Z',
    );
  });

  it('reads an empty box as a draft and nonsense as a refusable value', () => {
    expect(instantFromLocal('', 'Europe/London')).toBeNull();
    expect(instantFromLocal('tomorrow evening', 'Europe/London')).toBeUndefined();
    expect(instantFromLocal('2026-13-20T18:00', 'Europe/London')).toBeUndefined();
    expect(instantFromLocal('2026-09-20T25:00', 'Europe/London')).toBeUndefined();
  });

  it('round-trips an instant back into the box it came from', () => {
    for (const zone of ['Asia/Tokyo', 'Europe/London', 'America/New_York', 'UTC']) {
      const local = '2026-09-20T18:00';
      const instant = instantFromLocal(local, zone);
      expect(instant).not.toBeUndefined();
      expect(localFromInstant(instant?.toISOString() ?? null, zone)).toBe(local);
    }
  });

  it('round-trips across a DST boundary in the zone that has one', () => {
    // 2026-03-29 is the spring-forward Sunday in Europe/London.
    const local = '2026-03-29T13:30';
    const instant = instantFromLocal(local, 'Europe/London');
    expect(localFromInstant(instant?.toISOString() ?? null, 'Europe/London')).toBe(local);
  });

  it('renders midnight as 00:00 rather than 24:00', () => {
    // `hourCycle` defaults leave `h24` producing "24" for midnight in some
    // locales, which a `datetime-local` input refuses outright.
    const midnight = instantFromLocal('2026-09-20T00:00', 'Europe/London');
    expect(localFromInstant(midnight?.toISOString() ?? null, 'Europe/London')).toBe(
      '2026-09-20T00:00',
    );
  });

  it('is an empty box for no instant at all', () => {
    expect(localFromInstant(null, 'Europe/London')).toBe('');
    expect(localFromInstant('not-a-date', 'Europe/London')).toBe('');
  });
});

describe('the post form', () => {
  it('saves a draft when no instant is given', () => {
    const parsed = PostWriteSchema.safeParse(
      parsePostForm(
        form([
          ['kind', 'update'],
          ['title', 'Closed Monday'],
          ['body', ''],
          ['publishAt', ''],
          ['expiresAt', ''],
        ]),
        'Europe/London',
      ),
    );

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.publishAt).toBeNull();
    expect(parsed.success && parsed.data.body).toBeNull();
    expect(parsed.success && parsed.data.promoteFollowers).toBe(false);
  });

  it('refuses a schedule that is not a wall clock, at its own field', () => {
    const parsed = PostWriteSchema.safeParse(
      parsePostForm(
        form([
          ['kind', 'update'],
          ['title', 'Closed Monday'],
          ['publishAt', 'next week'],
        ]),
        'Europe/London',
      ),
    );

    expect(parsed.success).toBe(false);
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path[0])).toContain(
      'publishAt',
    );
  });

  it('reads a checked box as the follower promotion', () => {
    const parsed = PostWriteSchema.safeParse(
      parsePostForm(
        form([
          ['kind', 'promotion'],
          ['title', 'Two for one'],
          ['promoteFollowers', 'on'],
        ]),
        null,
      ),
    );
    expect(parsed.success && parsed.data.promoteFollowers).toBe(true);
  });

  it('treats half a call to action as none at all', () => {
    // A label with no action and an action with no label are both "no CTA":
    // the control is a pair and half of it says nothing.
    for (const half of [
      ['ctaAction', 'call'],
      ['ctaLabel', 'Ring us'],
    ] as const) {
      const parsed = PostWriteSchema.safeParse(
        parsePostForm(form([['kind', 'update'], ['title', 'Hello'], half]), null),
      );
      expect(parsed.success && parsed.data.cta).toBeNull();
    }
  });

  it('refuses an action a page button cannot promote', () => {
    // `save` and `share` are the page's own chrome, so `CUSTOM_CTA_ACTIONS`
    // excludes them and a CTA naming one is refused here as well as at the API.
    const parsed = PostWriteSchema.safeParse(
      parsePostForm(
        form([
          ['kind', 'update'],
          ['title', 'Hello'],
          ['ctaAction', 'save'],
          ['ctaLabel', 'Keep this'],
        ]),
        null,
      ),
    );
    expect(parsed.success).toBe(false);
  });
});

describe('the page branding form', () => {
  it('clears a logo with an empty box and keeps the slideshow in order', () => {
    const parsed = PageBrandingWriteSchema.safeParse(
      parseBrandingForm(
        form([
          ['logoMediaId', ''],
          ['slideshowMediaIds', 'aaaaaaaa-0000-4000-8000-000000000002'],
          ['slideshowMediaIds', 'aaaaaaaa-0000-4000-8000-000000000001'],
        ]),
      ),
    );

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.logoMediaId).toBeNull();
    expect(parsed.success && parsed.data.slideshowMediaIds).toEqual([
      'aaaaaaaa-0000-4000-8000-000000000002',
      'aaaaaaaa-0000-4000-8000-000000000001',
    ]);
  });
});

describe('the album form', () => {
  const photo = (n: number): string => `aaaaaaaa-0000-4000-8000-00000000000${String(n)}`;

  it('zips the three photo fields by position and drops half-filled rows', () => {
    const data = form([
      ['title', 'Kitchen refit'],
      ['itemMediaId', photo(1)],
      ['itemRole', 'before'],
      ['itemCaption', 'As we found it'],
      ['itemMediaId', photo(2)],
      ['itemRole', 'after'],
      ['itemCaption', ''],
      // A row somebody left alone: no photo chosen, so it is not an item.
      ['itemMediaId', ''],
      ['itemRole', 'photo'],
      ['itemCaption', ''],
    ]);

    const parsed = AlbumWriteSchema.safeParse(parseAlbumForm(data));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.items).toEqual([
      { mediaId: photo(1), role: 'before', caption: 'As we found it' },
      { mediaId: photo(2), role: 'after', caption: null },
    ]);
  });

  it('converts a typed price to integer minor units, once', () => {
    const parsed = AlbumWriteSchema.safeParse(
      parseAlbumForm(
        form([
          ['title', 'Kitchen refit'],
          ['costMin', '1200'],
          ['costMax', '1750.50'],
          ['costCurrency', 'gbp'],
          ['itemMediaId', photo(1)],
          ['itemRole', 'photo'],
        ]),
      ),
    );

    expect(parsed.success && parsed.data.costMinMinor).toBe(120_000);
    expect(parsed.success && parsed.data.costMaxMinor).toBe(175_050);
    expect(parsed.success && parsed.data.costCurrency).toBe('GBP');
  });

  it('reads an empty cost as “says nothing”, never as zero', () => {
    const parsed = AlbumWriteSchema.safeParse(
      parseAlbumForm(
        form([
          ['title', 'Kitchen refit'],
          ['costMin', ''],
          ['costMax', ''],
          ['costCurrency', ''],
          ['itemMediaId', photo(1)],
          ['itemRole', 'photo'],
        ]),
      ),
    );

    expect(parsed.success && parsed.data.costMinMinor).toBeNull();
    expect(parsed.success && parsed.data.costCurrency).toBeNull();
  });

  it('refuses a price that is not a number rather than sending NaN', () => {
    const parsed = AlbumWriteSchema.safeParse(
      parseAlbumForm(
        form([
          ['title', 'Kitchen refit'],
          ['costMin', 'about a grand'],
          ['itemMediaId', photo(1)],
          ['itemRole', 'photo'],
        ]),
      ),
    );
    expect(parsed.success).toBe(false);
  });
});

describe('the sponsor and group branding forms', () => {
  it('requires a logo and reads an empty link as none', () => {
    const parsed = SponsorWriteSchema.safeParse(
      parseSponsorForm(
        form([
          ['name', 'Corner Hardware'],
          ['logoMediaId', 'aaaaaaaa-0000-4000-8000-000000000001'],
          ['url', ''],
          ['description', ''],
        ]),
      ),
    );

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.url).toBeNull();
    expect(
      SponsorWriteSchema.safeParse(
        parseSponsorForm(
          form([
            ['name', 'Corner Hardware'],
            ['logoMediaId', ''],
          ]),
        ),
      ).success,
    ).toBe(false);
  });

  it('clears a group’s branding with two empty boxes', () => {
    const parsed = GroupBrandingWriteSchema.safeParse(
      parseGroupBrandingForm(
        form([
          ['logoMediaId', ''],
          ['websiteUrl', ''],
        ]),
      ),
    );
    expect(parsed.success && parsed.data).toEqual({ logoMediaId: null, websiteUrl: null });
  });
});

describe('moving one row in an order', () => {
  const ids = ['a', 'b', 'c'];

  it('moves the row it names, and sends the whole order', () => {
    expect(movedByOne(ids, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(movedByOne(ids, 'b', 1)).toEqual(['a', 'c', 'b']);
  });

  it('returns the same order at either end rather than nothing', () => {
    // A legal write that changes nothing, which keeps the button honest: a
    // control that silently did nothing is what this avoids.
    expect(movedByOne(ids, 'a', -1)).toEqual(ids);
    expect(movedByOne(ids, 'c', 1)).toEqual(ids);
  });

  it('refuses an id that is not in the list', () => {
    expect(movedByOne(ids, 'z', 1)).toBeUndefined();
  });
});

describe('the sections this task builds', () => {
  it('ships Posts and Portfolio under the permission their routes ask', () => {
    for (const segment of ['posts', 'portfolio']) {
      const node = NAV_NODES.find((entry) => entry.segment === segment);
      expect(node?.built, segment).toBe(true);
      expect(node?.task, segment).toBe('TASK-082b');
      // Both API route groups ask `permission.marketing.manage`, which §38
      // describes as "Posts, portfolio, branding, ads" in as many words.
      expect(node?.permission, segment).toBe('permission.marketing.manage');
    }
  });

  it('ships a group Sponsors node on the key its routes ask', () => {
    const node = GROUP_NAV.find((entry) => entry.segment === 'sponsors');
    expect(node?.anyOf).toEqual(['permission.group.edit']);
  });
});

describe('the custom CTA option list', () => {
  /*
   * Every promotable action needs a translation, in both locales.
   *
   * `next-intl` falls back to the **key** when a message is missing, so a
   * wrong or absent entry does not throw — it renders `request_quote` in a
   * dropdown, which is what the first browser run of P82b showed. The
   * catalogue is the source of truth and this holds both files to it.
   */
  const locales: readonly (readonly [string, Readonly<Record<string, string>>])[] = [
    ['en', enMessages.pageUpgrades.ctaOptions],
    ['es', esMessages.pageUpgrades.ctaOptions],
  ];

  it.each(locales)('names every promotable action in %s', (_locale, options) => {
    expect(Object.keys(options).toSorted()).toEqual([...CUSTOM_CTA_ACTIONS].toSorted());
    for (const [key, value] of Object.entries(options)) {
      expect(value, key).not.toBe(key);
      expect(value.length, key).toBeGreaterThan(0);
    }
  });

  it('offers no action the page’s own chrome owns', () => {
    // `save` and `share` are the page's, not the business's: a "Save" button
    // reworded by a business would be a control that lies about what it does.
    expect(CUSTOM_CTA_ACTIONS).not.toContain('save');
    expect(CUSTOM_CTA_ACTIONS).not.toContain('share');
  });
});

describe('the slideshow’s one video (TASK-325)', () => {
  const VIDEO = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';
  const A = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
  const B = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

  it('sends the chosen video first, in the same list as the photographs', () => {
    expect(slideshowWithVideo([A, B], VIDEO)).toEqual([VIDEO, A, B]);
    // No choice sends no video, which is how one is taken off.
    expect(slideshowWithVideo([A, B], '')).toEqual([A, B]);
    // Never twice, whatever the form posted.
    expect(slideshowWithVideo([A, VIDEO, B], VIDEO)).toEqual([VIDEO, A, B]);
  });

  it('travels through the form and still parses as a branding write', () => {
    const form = new FormData();
    form.set('logoMediaId', '');
    form.append('slideshowMediaIds', A);
    form.set('slideshowVideoId', VIDEO);
    const parsed = PageBrandingWriteSchema.safeParse(parseBrandingForm(form));
    expect(parsed.success && parsed.data.slideshowMediaIds).toEqual([VIDEO, A]);
  });

  it('finds the video a stored slideshow carries, by the listing’s own videos', () => {
    expect(slideshowVideoOf([A, VIDEO, B], [VIDEO])).toBe(VIDEO);
    expect(slideshowVideoOf([A, B], [VIDEO])).toBeNull();
    expect(slideshowVideoOf([], [])).toBeNull();
  });
});
