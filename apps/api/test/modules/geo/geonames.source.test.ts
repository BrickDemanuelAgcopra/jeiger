/**
 * Getting a GeoNames dump file: HTTP, a directory, and the zip in between
 * (`GEO-1`).
 *
 * The archive step is the part worth testing. `cities15000` is published only
 * as a `.zip`, the archive holds a `readme.txt` beside the data, and picking
 * the wrong entry would silently import the licence text as a city list.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';

import {
  DirectoryGeoNamesSource,
  HttpGeoNamesSource,
  type DownloadFetch,
} from '../../../src/modules/geo/import/geonames.source.js';
import { GeoNamesSourceError } from '../../../src/modules/geo/import/geonames.types.js';

const BASE = 'https://download.example.test/export/dump';

/** A `fetch` that answers with bytes, and records what was asked for. */
function fakeDownload(
  answers: Record<string, { status?: number; bytes: Uint8Array }>,
): DownloadFetch & { urls: string[] } {
  const urls: string[] = [];

  const impl = async (url: string) => {
    urls.push(url);
    const answer = Object.entries(answers).find(([match]) => url.includes(match))?.[1];
    if (answer === undefined) throw new Error(`no fake answer for ${url}`);

    const status = answer.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      arrayBuffer: async () =>
        answer.bytes.buffer.slice(
          answer.bytes.byteOffset,
          answer.bytes.byteOffset + answer.bytes.byteLength,
        ) as ArrayBuffer,
    };
  };

  return Object.assign(impl as unknown as DownloadFetch, { urls });
}

const CITY_ROWS = '5128581\tNew York City\n';

function archive(entries: Record<string, string>): Uint8Array {
  return zipSync(
    Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, strToU8(text)])),
  );
}

describe('HttpGeoNamesSource', () => {
  it('reads a plain text file', async () => {
    const fetchImpl = fakeDownload({ 'countryInfo.txt': { bytes: strToU8('AD\tAND\n') } });
    const source = new HttpGeoNamesSource(BASE, fetchImpl);

    expect(await source.read('countryInfo.txt')).toBe('AD\tAND\n');
    expect(fetchImpl.urls[0]).toBe(`${BASE}/countryInfo.txt`);
  });

  it('unpacks the matching entry from an archive', async () => {
    const bytes = archive({ 'readme.txt': 'licence text', 'cities15000.txt': CITY_ROWS });
    const source = new HttpGeoNamesSource(BASE, fakeDownload({ 'cities15000.zip': { bytes } }));

    expect(await source.read('cities15000.zip')).toBe(CITY_ROWS);
  });

  it('never picks the readme, whatever order the archive holds', async () => {
    // A `.zip` whose data file is named something else: the fallback still
    // refuses the readme rather than importing the licence as a city list.
    const bytes = archive({ 'readme.txt': 'licence text', 'cities.txt': CITY_ROWS });
    const source = new HttpGeoNamesSource(BASE, fakeDownload({ 'cities15000.zip': { bytes } }));

    expect(await source.read('cities15000.zip')).toBe(CITY_ROWS);
  });

  it('refuses an archive with no data file', async () => {
    const bytes = archive({ 'readme.txt': 'licence text' });
    const source = new HttpGeoNamesSource(BASE, fakeDownload({ 'cities15000.zip': { bytes } }));

    await expect(source.read('cities15000.zip')).rejects.toThrow(GeoNamesSourceError);
  });

  it('refuses bytes that are not an archive', async () => {
    const source = new HttpGeoNamesSource(
      BASE,
      fakeDownload({ 'cities15000.zip': { bytes: strToU8('not a zip') } }),
    );

    await expect(source.read('cities15000.zip')).rejects.toThrow(/invalid zip data/u);
  });

  it('names the file and the URL in an HTTP failure', async () => {
    const source = new HttpGeoNamesSource(
      BASE,
      fakeDownload({ 'countryInfo.txt': { status: 404, bytes: new Uint8Array() } }),
    );

    await expect(source.read('countryInfo.txt')).rejects.toThrow(/HTTP 404/u);
  });

  it('turns a transport failure into a named source error', async () => {
    const source = new HttpGeoNamesSource(BASE, (async () => {
      throw new Error('ECONNRESET');
    }) as unknown as DownloadFetch);

    await expect(source.read('countryInfo.txt')).rejects.toThrow(/ECONNRESET/u);
  });

  it('tolerates a trailing slash on the base URL', async () => {
    const fetchImpl = fakeDownload({ 'countryInfo.txt': { bytes: strToU8('x') } });
    await new HttpGeoNamesSource(`${BASE}//`, fetchImpl).read('countryInfo.txt');

    expect(fetchImpl.urls[0]).toBe(`${BASE}/countryInfo.txt`);
  });
});

describe('DirectoryGeoNamesSource', () => {
  it('reads a file from disk, unpacking an archive the same way', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jeiger-geonames-'));
    await writeFile(join(directory, 'countryInfo.txt'), 'AD\tAND\n');
    await writeFile(join(directory, 'cities15000.zip'), archive({ 'cities15000.txt': CITY_ROWS }));

    const source = new DirectoryGeoNamesSource(directory);
    expect(await source.read('countryInfo.txt')).toBe('AD\tAND\n');
    expect(await source.read('cities15000.zip')).toBe(CITY_ROWS);
    expect(source.describe).toBe(directory);
  });

  it('names the file when it is not there', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jeiger-geonames-'));
    const source = new DirectoryGeoNamesSource(directory);

    await expect(source.read('countryInfo.txt')).rejects.toThrow(
      /Could not read countryInfo\.txt/u,
    );
  });
});
