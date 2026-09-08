/**
 * The two ways of getting a GeoNames dump file.
 *
 * **HTTP**, from `geo.import_source_url` — what a connected cluster does — and
 * **a directory**, which is what the tests use and what an air-gapped or
 * mirrored deployment does. Both hand back UTF-8 text, so the parser never
 * learns which.
 *
 * `cities15000` is published only as a `.zip`, which is why there is an archive
 * step at all: Node ships `zlib` but no zip reader, so `fflate` (MIT, ~8kB) is
 * the one dependency this prompt adds. The alternative — telling an operator to
 * unpack the archive by hand before running the import — makes the connected
 * case worse to no benefit.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync } from 'fflate';

import { GeoNamesSourceError, type GeoNamesSource } from './geonames.types.js';

/**
 * How long one file download may take.
 *
 * `cities15000.zip` is a few megabytes and `download.geonames.org` is not fast;
 * two minutes is generous for it and still bounded, which is what matters —
 * this runs in a BullMQ job whose retry policy assumes the attempt ends.
 */
export const GEONAMES_DOWNLOAD_TIMEOUT_MS = 120_000;

/** The slice of `fetch` this uses, so a test supplies four lines. */
export type DownloadFetch = (
  input: string,
  init: { method: 'GET'; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

/** Reads the published dump over HTTP. */
export class HttpGeoNamesSource implements GeoNamesSource {
  readonly describe: string;

  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: DownloadFetch,
    private readonly timeoutMs: number = GEONAMES_DOWNLOAD_TIMEOUT_MS,
  ) {
    this.describe = baseUrl;
  }

  async read(fileName: string): Promise<string> {
    const url = `${this.baseUrl.replace(/\/+$/u, '')}/${fileName}`;

    let response: Awaited<ReturnType<DownloadFetch>>;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new GeoNamesSourceError(
        fileName,
        error instanceof Error ? error.message : 'the download failed',
      );
    }

    if (!response.ok) {
      throw new GeoNamesSourceError(fileName, `HTTP ${String(response.status)} from ${url}`);
    }

    return decode(fileName, new Uint8Array(await response.arrayBuffer()));
  }
}

/** Reads an already-downloaded dump from a directory. */
export class DirectoryGeoNamesSource implements GeoNamesSource {
  readonly describe: string;

  constructor(private readonly directory: string) {
    this.describe = directory;
  }

  async read(fileName: string): Promise<string> {
    try {
      return decode(fileName, new Uint8Array(await readFile(join(this.directory, fileName))));
    } catch (error) {
      if (error instanceof GeoNamesSourceError) throw error;
      throw new GeoNamesSourceError(
        fileName,
        error instanceof Error ? error.message : 'the file could not be read',
      );
    }
  }
}

/**
 * Bytes to text, unpacking a `.zip` on the way.
 *
 * A GeoNames archive holds the `.txt` of the same name plus a `readme.txt`, so
 * the entry is picked by extension and by *not* being the readme rather than by
 * position — an archive whose order changes should not silently import the
 * licence text as a city list.
 */
function decode(fileName: string, bytes: Uint8Array): string {
  if (!fileName.toLowerCase().endsWith('.zip')) return new TextDecoder().decode(bytes);

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (error) {
    throw new GeoNamesSourceError(
      fileName,
      error instanceof Error ? error.message : 'the archive could not be opened',
    );
  }

  const expected = fileName.replace(/\.zip$/iu, '.txt').toLowerCase();
  const named = Object.entries(entries).find(([name]) => name.toLowerCase() === expected);
  const fallback = Object.entries(entries).find(
    ([name]) => name.toLowerCase().endsWith('.txt') && !name.toLowerCase().includes('readme'),
  );

  const entry = named ?? fallback;
  if (entry === undefined) {
    throw new GeoNamesSourceError(fileName, `the archive holds no ${expected}`);
  }

  return new TextDecoder().decode(entry[1]);
}
