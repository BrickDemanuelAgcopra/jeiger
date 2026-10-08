/**
 * `/api/v1/public/engines/*` — the engines a licence sells (TASK-107c ·
 * `MON-4`; feature map §39 "RPS game engine, matching engine, review engine
 * embedded in partner apps"; ADR-172 §4).
 *
 * Each route computes over its body and nothing else (q1190), behind
 * `@SdkEngineRoute(engine)`: a `jsk_` key of a licence in force that covers
 * the engine, inside the licence's per-minute limit. Only a 2xx is metered, so
 * an input the engine refuses (400) costs the licensee nothing. `POST` because
 * the input is a body; nothing is created, so each answers 200.
 *
 * No `@Requires()`: §29's matrix sells no tier of an engine and there is no
 * `Principal` to ask one of — the licence is the entitlement, asked by
 * `SdkKeyGuard` on every call (`requires-sweep`'s `licence-key` waiver).
 */

import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SdkMatchingRankInputSchema,
  SdkReviewAggregateInputSchema,
  SdkRpsMatchInputSchema,
  type SdkMatchingRankResult,
  type SdkReviewAggregateResult,
  type SdkRpsMatchResult,
} from '@jeiger/contracts';

import { SdkEnginesService } from './engines/sdk-engines.service.js';
import { SdkEngineRoute } from './gateway/sdk-key.guard.js';
import { SdkMatchingRankDto, SdkReviewAggregateDto, SdkRpsMatchDto } from './sdk.dto.js';
import { parse, run } from './sdk.http.js';

@ApiTags('public/engines')
@Controller({ path: 'public/engines', version: '1' })
export class SdkEnginesController {
  constructor(private readonly engines: SdkEnginesService) {}

  @Post('rps/matches')
  @HttpCode(HttpStatus.OK)
  @SdkEngineRoute('rps')
  @ApiOperation({
    summary: 'Judge a Rock-Paper-Scissors match from its commit-reveal cycles.',
    description:
      'Each seat’s reveal is checked against its commitment (`sha256(pick || nonce)`); a missing or forged reveal is no pick. Draws replay; a double no-pick follows `doubleNoPick` (`replay` once, then cancel). A cycle sent after the match ended is refused. One metered `rps` call.',
  })
  @ApiOkResponse({
    description: 'An `SdkRpsMatchResult`: every cycle, the score, the status and the winner.',
  })
  judge(@Body() body: SdkRpsMatchDto): Promise<SdkRpsMatchResult> {
    const input = parse(SdkRpsMatchInputSchema, body, 'a match the RPS engine can judge');
    return run(async () => this.engines.judgeRps(input));
  }

  @Post('matching/rankings')
  @HttpCode(HttpStatus.OK)
  @SdkEngineRoute('matching')
  @ApiOperation({
    summary: 'Rank a pool of candidates for one viewer.',
    description:
      'JEIGER’s dating ranking over your candidates, your weights and your seed: the same seed and pool always rank the same way. One metered `matching` call, however large the pool.',
  })
  @ApiOkResponse({
    description: 'An `SdkMatchingRankResult`: every candidate, best first, with its score.',
  })
  rank(@Body() body: SdkMatchingRankDto): Promise<SdkMatchingRankResult> {
    const input = parse(SdkMatchingRankInputSchema, body, 'a pool the matching engine can rank');
    return run(async () => this.engines.rank(input));
  }

  @Post('reviews/aggregates')
  @HttpCode(HttpStatus.OK)
  @SdkEngineRoute('reviews')
  @ApiOperation({
    summary: 'Aggregate ratings into the figure a card shows.',
    description:
      'The average rounded to one decimal place — withheld below `minReviewsForDisplay`, with the count still given — and a histogram. One metered `reviews` call.',
  })
  @ApiOkResponse({ description: 'An `SdkReviewAggregateResult`.' })
  aggregate(@Body() body: SdkReviewAggregateDto): Promise<SdkReviewAggregateResult> {
    const input = parse(
      SdkReviewAggregateInputSchema,
      body,
      'ratings the review engine can aggregate',
    );
    return run(async () => this.engines.aggregate(input));
  }
}
