/**
 * `checkPhotos` — the launch catalogue's photos, checked before anything is
 * written (TASK-117a). Real image files, made with `sharp` in a temp folder.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  checkPhotos,
  expectedPhotos,
} from '../../src/infra/launch-catalogue/launch-catalogue.photos.js';

const SHORT_SIDE = 900;

function sizeFor(ratio: string): { width: number; height: number } {
  const [w = 1, h = 1] = ratio.split(':').map(Number);
  return w >= h
    ? { width: Math.round((SHORT_SIDE * w) / h), height: SHORT_SIDE }
    : { width: SHORT_SIDE, height: Math.round((SHORT_SIDE * h) / w) };
}

async function image(file: string, width: number, height: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await sharp({ create: { width, height, channels: 3, background: '#c08040' } })
    .png()
    .toFile(file);
}

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'launch-photos-'));
  await Promise.all(
    expectedPhotos().map(async (photo) => {
      const { width, height } = sizeFor(photo.ratio);
      await image(join(folder, `${photo.path}.png`), width, height);
    }),
  );
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('checkPhotos', () => {
  it('finds all 48 when every photo is there at its ratio', async () => {
    const result = await checkPhotos(folder);

    expect(result.problems).toEqual([]);
    expect(result.notes).toEqual([]);
    expect(result.found).toHaveLength(48);
  });

  it('accepts a .jpg in place of a .png', async () => {
    const [first] = expectedPhotos();
    if (first === undefined) throw new Error('no photos expected');
    await rm(join(folder, `${first.path}.png`));
    await sharp({ create: { width: 1350, height: 900, channels: 3, background: '#000' } })
      .jpeg()
      .toFile(join(folder, `${first.path}.jpg`));

    const result = await checkPhotos(folder);

    expect(result.problems).toEqual([]);
    expect(result.found.find((photo) => photo.path === first.path)?.file).toMatch(/\.jpg$/u);
  });

  it('names a missing photo, a side over 4096, a tiny one and a file that is not an image', async () => {
    const [missing, huge, tiny, fake] = expectedPhotos();
    if (missing === undefined || huge === undefined || tiny === undefined || fake === undefined) {
      throw new Error('too few photos expected');
    }
    await rm(join(folder, `${missing.path}.png`));
    await image(join(folder, `${huge.path}.png`), 4097, 3000);
    await image(join(folder, `${tiny.path}.png`), 600, 400);
    await writeFile(join(folder, `${fake.path}.png`), 'not an image');

    const result = await checkPhotos(folder);

    expect(result.problems).toEqual([
      `${missing.path}: missing (tried .png, .jpg, .jpeg, .webp)`,
      `${huge.path}: 4097×3000, a side is over 4096 px`,
      `${tiny.path}: 600×400, the short side is under 640 px`,
      `${fake.path}: not a readable image`,
    ]);
    expect(result.found).toHaveLength(44);
  });

  it('notes, but accepts, a photo whose shape is not the prompt’s', async () => {
    const square = expectedPhotos().find((photo) => photo.ratio === '1:1');
    if (square === undefined) throw new Error('no square photo expected');
    await image(join(folder, `${square.path}.png`), 900, 1600);

    const result = await checkPhotos(folder);

    expect(result.problems).toEqual([]);
    expect(result.notes).toEqual([
      `${square.path}: 900×1600 is not 1:1; it will show at its own shape`,
    ]);
    expect(result.found).toHaveLength(48);
  });
});
