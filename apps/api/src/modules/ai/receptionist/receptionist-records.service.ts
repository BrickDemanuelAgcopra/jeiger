/**
 * What happens to a call after it ends (P99a · `AIP-1`; feature map §23
 * "recording, transcription, AI summary", Super Admin "retention/security";
 * ADR-133 §5). Run by `api-worker` alone.
 *
 * ## Transcription and summary
 *
 * A recorded call's audio is fetched from the provider that holds it and
 * handed to `AI_ENGINE.transcribe` — gated `receptionist` on the **owner**
 * (the account the add-on was sold to), never stored here as audio. The
 * transcript, or for an unrecorded call the turns the receptionist heard and
 * said, goes to the summary prompt (`receptionist.summary_prompt_key`, which
 * ships unregistered). An AI refusal of either — off, unregistered, not
 * entitled, a provider error — is final and leaves that half empty: retrying a
 * refusal is a loop, and the call log reads the same either way. A failure to
 * **fetch** the recording is thrown, so the queue retries it.
 *
 * ## Retention
 *
 * `receptionist.retention`: after `recordingDays` the recording is deleted
 * **at the provider** (the only copy) and the row says so; after
 * `transcriptDays` the call's words — its turns, message, lead answers,
 * transcript, summary and the caller's number — are erased and the row stays
 * as a count (`redacted_at`). One batch per run; the next run takes the rest.
 * A recording whose provider is not available is left for a later run, never
 * marked deleted.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { receptionistRetentionCutoffs } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AI_ENGINE, AiRefusedError, type AiEnginePort } from '../ai.port.js';
import { ReceptionistAccess } from './receptionist-access.service.js';
import type { ReceptionistSummaryJob } from './receptionist.jobs.js';
import { ReceptionistStore } from './receptionist.store.js';
import { TelephonyRegistry } from './telephony/telephony.port.js';

const SUMMARY_MAX = 2_000;
const TRANSCRIPT_MAX = 50_000;

export type SummaryOutcome = 'summarised' | 'skipped' | 'nothing_to_summarise';

export interface RetentionOutcome {
  readonly recordingsDeleted: number;
  readonly recordingsLeft: number;
  readonly callsRedacted: number;
}

@Injectable()
export class ReceptionistRecordsService {
  private readonly logger = new Logger(ReceptionistRecordsService.name);

  constructor(
    private readonly store: ReceptionistStore,
    private readonly access: ReceptionistAccess,
    private readonly telephony: TelephonyRegistry,
    private readonly config: ConfigStore,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  async summarise(job: ReceptionistSummaryJob, now = new Date()): Promise<SummaryOutcome> {
    const row = await this.store.callById(job.callId);
    if (row === null || row.redactedAt !== null || row.summarisedAt !== null) return 'skipped';
    const facts = await this.access.facts(row.businessId);
    const owner = facts === undefined ? null : await this.access.ownerContext(facts);

    let transcript: string | null = null;
    if (row.recordingRef !== null && row.recordingDeletedAt === null && owner !== null) {
      const adapter = this.telephony.byName(row.provider);
      if (adapter !== undefined && this.ai !== null) {
        // A fetch failure throws: the queue retries it.
        const audio = await adapter.fetchRecording(row.recordingRef);
        transcript = await this.refusable(async () => {
          const result = await this.ai?.transcribe(
            audio.data,
            audio.mimeType,
            'receptionist',
            owner,
            {
              language: row.language,
            },
          );
          return result === undefined ? null : result.text.trim().slice(0, TRANSCRIPT_MAX) || null;
        });
      }
    }

    const heard =
      transcript ??
      (row.state?.history ?? []).map((entry) => `${entry.role}: ${entry.text}`).join('\n');
    if (heard.trim().length === 0) {
      await this.store.setSummary(row.id, transcript, null, now);
      return 'nothing_to_summarise';
    }

    let summary: string | null = null;
    if (owner !== null && facts !== undefined && this.ai !== null) {
      const promptKey = await this.config.get('receptionist.summary_prompt_key');
      summary = await this.refusable(async () => {
        const result = await this.ai?.run(
          promptKey,
          {
            businessName: facts.name,
            language: row.language,
            transcript: heard,
            message: row.message ?? '',
            lead: row.lead.map((answer) => `${answer.question}: ${answer.answer}`).join('\n'),
          },
          owner,
        );
        return result === undefined ? null : result.text.trim().slice(0, SUMMARY_MAX) || null;
      });
    }
    await this.store.setSummary(row.id, transcript, summary, now);
    return 'summarised';
  }

  async sweepRetention(now: Date, batch: number): Promise<RetentionOutcome> {
    const rules = await this.config.get('receptionist.retention');
    const cut = receptionistRetentionCutoffs(now, rules);

    let recordingsDeleted = 0;
    let recordingsLeft = 0;
    for (const due of await this.store.recordingsDue(cut.recordingsBefore, batch)) {
      const adapter = this.telephony.byName(due.provider);
      if (adapter === undefined || !adapter.isConfigured()) {
        recordingsLeft += 1;
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- one provider call at a time, in age order.
        await adapter.deleteRecording(due.recordingRef);
        // oxlint-disable-next-line no-await-in-loop -- marked only after the provider said so.
        await this.store.markRecordingDeleted(due.id, now);
        recordingsDeleted += 1;
      } catch (error) {
        recordingsLeft += 1;
        this.logger.error(
          `could not delete the recording of call ${due.id}; the next run retries: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    const callsRedacted = await this.store.redactBefore(cut.transcriptsBefore, now, batch);
    return { recordingsDeleted, recordingsLeft, callsRedacted };
  }

  /** An AI refusal is an answer (`null`), not an error to retry. */
  private async refusable(work: () => Promise<string | null>): Promise<string | null> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AiRefusedError) {
        this.logger.log(`receptionist AI call refused (${error.reason})`);
        return null;
      }
      throw error;
    }
  }
}
