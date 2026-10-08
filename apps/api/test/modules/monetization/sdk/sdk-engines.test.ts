/**
 * The engines compute over the caller's input and nothing else (TASK-107c ·
 * ADR-172 §4, PRD §12 q1190) — held by grep, so a later edit that injects a
 * store, a port or a config read into the engine service fails here — and the
 * engine refusals reach the wire as `invalid` with the cycle they name.
 */

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { rpsCommitHash } from '@jeiger/contracts/crypto';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { SdkEnginesService } from '../../../../src/modules/monetization/sdk/engines/sdk-engines.service.js';
import { run } from '../../../../src/modules/monetization/sdk/sdk.http.js';
import { SdkRejectedError } from '../../../../src/modules/monetization/sdk/sdk.types.js';

const ENGINE_FILE = join(
  import.meta.dirname,
  '../../../../src/modules/monetization/sdk/engines/sdk-engines.service.ts',
);

function reveal(pick: 'rock' | 'paper' | 'scissors') {
  const nonce = randomBytes(16).toString('hex');
  return { commit: rpsCommitHash(pick, nonce), pick, nonce };
}

describe('the engine service reads no JEIGER data', () => {
  const source = readFileSync(ENGINE_FILE, 'utf8');

  it('is built with nothing injected', () => {
    expect(SdkEnginesService.length).toBe(0);
    expect(source).not.toMatch(/constructor\s*\(/u);
  });

  it('imports only the contracts and its own refusal', () => {
    const imports = [...source.matchAll(/from '([^']+)'/gu)].map((match) => match[1]);
    expect(imports.toSorted()).toEqual([
      '../sdk.types.js',
      '@jeiger/contracts',
      '@jeiger/contracts/crypto',
      '@nestjs/common',
    ]);
    for (const word of ['Store', 'Port', 'ConfigStore', 'Inject(', 'query(', 'Redis']) {
      expect(source).not.toContain(word);
    }
  });
});

describe('SdkEnginesService', () => {
  const engines = new SdkEnginesService();

  it('judges, ranks and aggregates', () => {
    expect(
      engines.judgeRps({
        bestOf: 1,
        doubleNoPick: 'replay',
        cycles: [{ challenger: reveal('paper'), challengee: reveal('rock') }],
      }),
    ).toMatchObject({
      status: 'decided',
      winner: 'challenger',
      score: { challenger: 1, challengee: 0 },
    });
    expect(engines.aggregate({ scaleMax: 5, minReviewsForDisplay: 3, ratings: [5, 5] })).toEqual({
      rating: null,
      reviewCount: 2,
      displayed: false,
      histogram: [0, 0, 0, 0, 2],
    });
    expect(
      engines
        .rank({
          seed: 's',
          viewer: { interests: [] },
          weights: {
            priority: 0,
            likedYou: 1,
            proximity: 0,
            recency: 0,
            sharedInterests: 0,
            verified: 0,
          },
          candidates: [
            {
              id: 'cold',
              distanceKm: null,
              updatedAt: '2026-10-01T00:00:00.000Z',
              interests: [],
              verified: false,
              priority: false,
              likedYou: false,
            },
            {
              id: 'warm',
              distanceKm: null,
              updatedAt: '2026-10-01T00:00:00.000Z',
              interests: [],
              verified: false,
              priority: false,
              likedYou: true,
            },
          ],
        })
        .ranked.map((entry) => entry.id),
    ).toEqual(['warm', 'cold']);
  });

  it('refuses a cycle after the end as `invalid`, naming it, and the wire says 400', async () => {
    const late = () =>
      engines.judgeRps({
        bestOf: 1,
        doubleNoPick: 'cancel',
        cycles: [
          { challenger: null, challengee: null },
          { challenger: reveal('rock'), challengee: null },
        ],
      });
    expect(late).toThrow(SdkRejectedError);
    try {
      late();
    } catch (error) {
      expect((error as SdkRejectedError).fieldErrors).toEqual([
        expect.objectContaining({ path: 'cycles.1' }),
      ]);
    }
    await expect(run(async () => late())).rejects.toBeInstanceOf(BadRequestException);
  });
});
