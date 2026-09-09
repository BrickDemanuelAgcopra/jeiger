/**
 * The small pieces the pipeline is assembled from: the object-key layout, the
 * owner registry's failure modes, the event publisher's refusal to throw, and
 * the ffmpeg spawn wrapper.
 *
 * Each is here because it is load-bearing somewhere a bigger test would not
 * notice it breaking — a key shape three call sites have to agree on, a
 * registry whose *default* is the security property, a publisher whose whole
 * job is to not take down the write it follows, and a spawn that must never see
 * a shell.
 */

import { describe, expect, it, vi } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import { bigintAsNumber } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { ProfileMediaOwnerContributor } from '../../../src/modules/content/media/owners/profile-owner.contributor.js';
import {
  mediaPrefix,
  originalKey,
  variantKey,
} from '../../../src/modules/content/media/storage-keys.js';
import { FfmpegError, run } from '../../../src/modules/content/media/transcode/ffmpeg.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { FakeEventBus } from './support/fakes.js';

const OWNER = '11111111-2222-4333-8444-555555555555';
const MEDIA = '22222222-2222-4333-8444-555555555555';
const OTHER = '33333333-2222-4333-8444-555555555555';

const principal = (id: string): Principal => ({ id }) as unknown as Principal;

describe('the object-key layout', () => {
  it('puts every object for one item under one prefix', () => {
    const prefix = mediaPrefix('business', OWNER, MEDIA);

    // A deletion is then a prefix sweep rather than a list of keys the row has
    // to have recorded correctly.
    expect(originalKey('business', OWNER, MEDIA, 'png').startsWith(prefix)).toBe(true);
    expect(variantKey('business', OWNER, MEDIA, 'thumb', 'webp').startsWith(prefix)).toBe(true);
  });

  it('names the variant and its format, so two formats are two objects', () => {
    expect(variantKey('profile', OWNER, MEDIA, 'thumb', 'webp')).toBe(
      `media/profile/${OWNER}/${MEDIA}/thumb.webp`,
    );
    expect(variantKey('profile', OWNER, MEDIA, 'thumb', 'avif')).toBe(
      `media/profile/${OWNER}/${MEDIA}/thumb.avif`,
    );
  });

  it('refuses a key S3 would mis-handle before it reaches the network', () => {
    expect(() => originalKey('profile', '../escape', MEDIA, 'png')).toThrow(
      /not a valid object key/u,
    );
  });
});

describe('the owner registry', () => {
  it('denies an owner type nobody has claimed', async () => {
    const registry = new MediaOwnerRegistry();

    // The default *is* the security property: P19 forgetting to register
    // `business` must be a 403, not a page anyone can upload to.
    expect(await registry.canManage('business', OWNER, principal(OWNER))).toBe(false);
    expect(await registry.isVisible('business', OWNER, principal(OWNER))).toBe(false);
    expect(registry.claimed()).toEqual([]);
  });

  it('denies when a contributor throws, rather than assuming yes', async () => {
    const registry = new MediaOwnerRegistry();
    registry.register({
      ownerType: 'business',
      canManage: async () => {
        throw new Error('the business service is down');
      },
      isVisible: async () => {
        throw new Error('the business service is down');
      },
    });

    // Returning true on an error is how an outage in one module becomes an
    // upload path in another.
    expect(await registry.canManage('business', OWNER, principal(OWNER))).toBe(false);
    expect(await registry.isVisible('business', OWNER, null)).toBe(false);
  });

  it('refuses a second claim on one owner type', () => {
    const registry = new MediaOwnerRegistry();
    const contributor = {
      ownerType: 'group' as const,
      canManage: async () => true,
      isVisible: async () => true,
    };
    registry.register(contributor);

    // Two modules each believing they own `group` would silently give one of
    // them the last word.
    expect(() => registry.register(contributor)).toThrow(/already claimed/u);
  });

  it('lists what is claimed, sorted', () => {
    const registry = new MediaOwnerRegistry();
    for (const ownerType of ['review', 'business'] as const) {
      registry.register({
        ownerType,
        canManage: async () => true,
        isVisible: async () => true,
      });
    }
    expect(registry.claimed()).toEqual(['business', 'review']);
  });
});

describe('the profile contributor', () => {
  it('registers itself for `profile` and nothing else', () => {
    const registry = new MediaOwnerRegistry();
    new ProfileMediaOwnerContributor(registry).onModuleInit();

    expect(registry.claimed()).toEqual(['profile']);
  });

  it('is self-ownership, which needs no table', async () => {
    const contributor = new ProfileMediaOwnerContributor(new MediaOwnerRegistry());

    expect(await contributor.canManage(principal(OWNER), OWNER)).toBe(true);
    expect(await contributor.canManage(principal(OTHER), OWNER)).toBe(false);
  });

  it('shows a profile album to its owner and to nobody else, for now', async () => {
    const contributor = new ProfileMediaOwnerContributor(new MediaOwnerRegistry());

    // P18 owns profile privacy and replaces this. Until then the conservative
    // answer is the correct one: the cost of being wrong the other way is a
    // dating photo served to someone the user blocked.
    expect(await contributor.isVisible(principal(OWNER), OWNER)).toBe(true);
    expect(await contributor.isVisible(principal(OTHER), OWNER)).toBe(false);
    expect(await contributor.isVisible(null, OWNER)).toBe(false);
  });
});

describe('the event publisher', () => {
  it('publishes a change with the actor and the owner on it', async () => {
    const bus = new FakeEventBus();
    const events = new MediaEvents(bus as unknown as EventBusPublisher);

    await events.changed({
      mediaId: MEDIA,
      ownerType: 'business',
      ownerId: OWNER,
      action: 'approved',
      actorId: OTHER,
      actorType: 'admin',
    });

    expect(bus.published).toEqual([
      {
        name: 'media.updated',
        payload: {
          action: 'approved',
          mediaId: MEDIA,
          ownerType: 'business',
          ownerId: OWNER,
        },
      },
    ]);
  });

  it('attributes a worker-originated change to the system, not to nobody', async () => {
    const bus = new FakeEventBus();
    const events = new MediaEvents(bus as unknown as EventBusPublisher);
    const publish = vi.spyOn(bus, 'publish');

    await events.changed({
      mediaId: MEDIA,
      ownerType: 'profile',
      ownerId: OWNER,
      action: 'transcoded',
      actorId: null,
    });

    expect(publish.mock.calls[0]?.[0]).toMatchObject({ actor: { type: 'system' } });
  });

  it('carries the report count, which is P25’s first triage signal', async () => {
    const bus = new FakeEventBus();
    const events = new MediaEvents(bus as unknown as EventBusPublisher);

    await events.reported({
      mediaId: MEDIA,
      ownerType: 'business',
      ownerId: OWNER,
      reporterId: OTHER,
      reason: 'weapon',
      reportCount: 3,
    });

    expect(bus.published[0]).toMatchObject({
      name: 'media.reported',
      payload: { reason: 'weapon', reportCount: 3 },
    });
  });

  it('logs a failed publish and never throws it at the caller', async () => {
    const broken = {
      publish: async () => {
        throw new Error('Redis is unreachable');
      },
    };
    const events = new MediaEvents(broken as unknown as EventBusPublisher);

    // The write is already committed by the time this runs: a lost event costs
    // a stale index entry until the next reindex, not a wrong write.
    await expect(
      events.changed({
        mediaId: MEDIA,
        ownerType: 'profile',
        ownerId: OWNER,
        action: 'created',
        actorId: OWNER,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('the ffmpeg spawn wrapper', () => {
  it('says plainly when the binary is not in this image', async () => {
    await expect(run('jeiger-no-such-binary', ['-version'], 1_000)).rejects.toThrow(
      /Only the api-worker image installs ffmpeg/u,
    );
  });

  it('reports a non-zero exit with the code', async () => {
    // `node -e process.exit(3)`: a real child process, a real failure.
    await expect(run(process.execPath, ['-e', 'process.exit(3)'], 10_000)).rejects.toMatchObject({
      name: 'FfmpegError',
      exitCode: 3,
    });
  });

  it('returns stdout on success', async () => {
    await expect(run(process.execPath, ['-e', 'process.stdout.write("ok")'], 10_000)).resolves.toBe(
      'ok',
    );
  });

  it('kills a process that outruns its timeout', async () => {
    // A malformed container can make ffmpeg sit forever, and a job that never
    // returns holds a worker slot until the pod is restarted.
    const error = await run(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], 200).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(FfmpegError);
    expect((error as FfmpegError).message).toMatch(/exceeded 200ms and was killed/u);
  });

  it('bounds the stderr it keeps', async () => {
    const error = (await run(
      process.execPath,
      ['-e', 'process.stderr.write("x".repeat(50000)); process.exit(1)'],
      10_000,
    ).catch((caught: unknown) => caught)) as FfmpegError;

    // ffmpeg writes a progress line per second; keeping fifteen minutes of them
    // to throw away is megabytes of string.
    expect(error.stderr.length).toBeLessThanOrEqual(8_192);
  });
});

describe('the bigint columns', () => {
  it('come back as numbers, not as the strings `pg` hands over', () => {
    // Without this, `byteSize > limit` is a string comparison that answers
    // `'9' > '10'` — and every size limit stops working for exactly the files
    // that matter.
    expect(bigintAsNumber.from('9')).toBe(9);
    expect(bigintAsNumber.from('10')).toBe(10);
    expect((bigintAsNumber.from('9') as number) > (bigintAsNumber.from('10') as number)).toBe(
      false,
    );
  });

  it('passes a number through untouched, and keeps null null', () => {
    expect(bigintAsNumber.from(42)).toBe(42);
    expect(bigintAsNumber.from(null)).toBeNull();
    expect(bigintAsNumber.to(42)).toBe(42);
  });
});
