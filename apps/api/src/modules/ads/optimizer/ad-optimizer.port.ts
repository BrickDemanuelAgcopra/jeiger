/**
 * `AD_OPTIMIZER` — feature map §26's "AI optimization" hook (P79; ADR-087 §7).
 *
 * A port with one adapter, `none`, which suggests nothing. No document names
 * what the optimiser does, which model runs it or what it may change, so the
 * hook exists — the campaign screen can ask it, and P84's AI work can bind a
 * real adapter without touching this module — and it answers "no suggestions"
 * rather than inventing advice (PRD §12 q517). A suggestion is advice only: an
 * optimiser never edits a campaign, and a creative's `quality` score is set by
 * an administrator until a document says a model may.
 */

import { Injectable } from '@nestjs/common';
import type { AdCampaign, AdReport, AdSuggestion } from '@jeiger/contracts';

export const AD_OPTIMIZER = Symbol.for('jeiger:ads:optimizer');

export interface AdOptimizerPort {
  readonly name: string;
  suggest(campaign: AdCampaign, recent: AdReport): Promise<readonly AdSuggestion[]>;
}

@Injectable()
export class NoAdOptimizer implements AdOptimizerPort {
  readonly name = 'none';

  suggest(): Promise<readonly AdSuggestion[]> {
    return Promise.resolve([]);
  }
}
