/**
 * Voice search (`SRCH-2`; feature map §5 row 3 "voice … search", "speech
 * provider"; ADR-092).
 *
 * ## The bytes are checked, transcribed and forgotten
 *
 * Nothing here is stored. The recording is a request body on its way to a
 * vendor and back as a string: no `media` row, no object in a bucket, no
 * `search_query_stats` entry, and neither the log line nor `ai_usage_daily`
 * carries a byte of it. A recording of somebody's voice is the most personal
 * thing this platform handles and the safest place to keep it is nowhere —
 * which is also why this is not an upload through `modules/content`, where
 * everything is kept by design.
 *
 * ## The magic bytes decide what it is
 *
 * CLAUDE.md's media rule, and it applies whether or not a file is stored: the
 * filename and the declared content type are never consulted, `file-type`
 * identifies the container from its header, and the result is checked against
 * **`upload.allowed_audio_mime_types`** — the platform's one statement of what
 * its own recorders emit (iOS writes `audio/mp4`, Chrome's `MediaRecorder`
 * writes a WebM that sniffs as video). A second list here would be the same
 * agreement written twice and would drift the first time a phone OS changed
 * container.
 *
 * ## It is refused rather than degraded
 *
 * Unlike the embedding and the interpretation — which fall back to the search
 * the caller asked for — a voice search with no transcription has **nothing to
 * search**, so the route answers an error a client can act on. The four reasons
 * are four different things to do about it: `off` (turn the setting on),
 * `unavailable` (configure a speech provider, or wait out the vendor),
 * `too_large` (say less) and `unsupported_audio` (record in a format the
 * platform reads).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { fileTypeFromBuffer } from 'file-type';
import type { SearchInterpretation, VoiceSearchResult } from '@jeiger/contracts';

import { AI_ENGINE, AiRefusedError, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { NaturalLanguageQueryService } from './nl-query.service.js';

/** Why a recording could not become a search. Four reasons, four remedies. */
export type VoiceSearchRefusal = 'off' | 'unavailable' | 'too_large' | 'unsupported_audio';

export class VoiceSearchRejectedError extends Error {
  constructor(
    readonly reason: VoiceSearchRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'VoiceSearchRejectedError';
  }
}

/** Who is asking, as much of it as a transcription needs. */
export interface VoiceSearchCaller {
  readonly userId: string;
  readonly region?: string | undefined;
}

@Injectable()
export class VoiceSearchService {
  private readonly logger = new Logger(VoiceSearchService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly naturalLanguage: NaturalLanguageQueryService,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  async transcribe(audio: Buffer, caller: VoiceSearchCaller): Promise<VoiceSearchResult> {
    const scope: { region?: string } = caller.region === undefined ? {} : { region: caller.region };
    const settings = await this.config.get('search.voice', scope);

    if (!settings.enabled) {
      throw new VoiceSearchRejectedError('off', 'Voice search is switched off.');
    }
    if (this.ai === null) {
      throw new VoiceSearchRejectedError('unavailable', 'No speech provider is configured.');
    }
    if (audio.byteLength > settings.maxBytes) {
      throw new VoiceSearchRejectedError('too_large', 'That recording is too long.');
    }

    const mimeType = await this.sniff(audio);

    let text: string;
    try {
      text = (
        await this.ai.transcribe(
          audio,
          mimeType,
          // `null`: §29 sells no tier of voice search, so a feature key would
          // refuse every account at the `plan` step. What stands in for it is
          // the route's session requirement and its throttle bucket —
          // `AiGateKey` writes the argument out.
          null,
          {
            userId: caller.userId,
            audience: 'consumer',
            ...(caller.region === undefined ? {} : { country: caller.region }),
          },
          {
            timeoutMs: settings.timeoutMs,
            ...(settings.language === null ? {} : { language: settings.language }),
          },
        )
      ).text.trim();
    } catch (error) {
      // Never the vendor's message: it can carry a request id, a key fragment
      // or — for a transcription — a fragment of what somebody said.
      const reason = error instanceof AiRefusedError ? error.reason : 'unknown';
      this.logger.warn(`voice search could not transcribe (${reason})`);
      throw new VoiceSearchRejectedError('unavailable', 'That recording could not be transcribed.');
    }

    return { text, interpretation: await this.interpret(text, caller) };
  }

  /* ---------------------------------------------------------------- private */

  /**
   * What the bytes actually are, checked against the platform's own list.
   *
   * A container that cannot be identified is refused rather than passed to a
   * vendor with a guess — the rule `sniffAllowedType` states for an upload, and
   * it holds here for a second reason: a vendor charges for a request it cannot
   * decode just as much as for one it can.
   */
  private async sniff(audio: Buffer): Promise<string> {
    const allowed = await this.config.get('upload.allowed_audio_mime_types');
    const detected = await fileTypeFromBuffer(audio);

    if (detected === undefined || !allowed.includes(detected.mime)) {
      throw new VoiceSearchRejectedError(
        'unsupported_audio',
        'That is not a recording this platform can read.',
      );
    }
    return detected.mime;
  }

  /**
   * The same parse `?nl=true` runs, so one recording is one round trip.
   *
   * A client that had to transcribe and then send the text back for a second
   * model call would be paying two latencies for one utterance — and the
   * transcript is a sentence by definition, which is exactly the input the
   * parse is for.
   */
  private async interpret(
    text: string,
    caller: VoiceSearchCaller,
  ): Promise<SearchInterpretation | null> {
    if (text.length === 0) return null;
    return this.naturalLanguage.interpret(
      text,
      {
        userId: caller.userId,
        audience: 'consumer',
        ...(caller.region === undefined ? {} : { country: caller.region }),
      },
      caller.region,
    );
  }
}
