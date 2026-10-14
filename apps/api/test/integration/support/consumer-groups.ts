import type { Redis } from 'ioredis';

/** Every stream key in this Redis. */
async function streamKeys(redis: Redis): Promise<string[]> {
  const keys: string[] = [];
  let cursor = '0';
  do {
    // oxlint-disable-next-line no-await-in-loop -- a SCAN cursor is sequential: each call needs the last one's cursor.
    const [next, batch] = await redis.scan(cursor, 'TYPE', 'stream', 'COUNT', 1000);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== '0');
  return keys;
}

/**
 * Every `stream/group` pair in this Redis, sorted — the event bus's consumer
 * groups are what a process joins when it starts reading (TASK-108o).
 */
export async function consumerGroups(redis: Redis): Promise<string[]> {
  const perStream = await Promise.all(
    (await streamKeys(redis)).map(async (key) => {
      const groups = (await redis.xinfo('GROUPS', key)) as unknown[][];
      return groups.map((group) => `${key}/${String(group[group.indexOf('name') + 1])}`);
    }),
  );
  return perStream.flat().toSorted();
}

/**
 * Destroys every consumer group, so a test that asserts "none were joined"
 * cannot pass on groups another file left behind. Test Redis only.
 */
export async function destroyConsumerGroups(redis: Redis): Promise<void> {
  await Promise.all(
    (await consumerGroups(redis)).map(async (pair) => {
      const slash = pair.lastIndexOf('/');
      await redis.xgroup('DESTROY', pair.slice(0, slash), pair.slice(slash + 1));
    }),
  );
}
