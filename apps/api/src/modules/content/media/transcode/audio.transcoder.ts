/**
 * A voice note, probed and re-encoded (P71 · `SOC-2`; feature map §19 "voice
 * notes"; ADR-079).
 *
 * **Only the audio stream is kept** (`-vn`, and `-map 0:a:0` so the first
 * audio stream is the one taken): recorders write voice into containers that
 * can also hold video (Chrome's WebM, Safari's MP4), and a "voice note" that
 * carried a picture would be a way to send an unmoderated image through the
 * audio path. `-map_metadata -1` drops container metadata — the audio
 * equivalent of stripping EXIF, since a recorder can write a device name or a
 * location into it.
 *
 * AAC-LC in MP4 (`audio/mp4`) with `+faststart`, at `media.audio_bitrate_kbps`
 * — the one format every browser and phone JEIGER targets plays. Mono: a
 * voice note is one voice, and a second channel doubles the bytes for nothing.
 *
 * The same two rules as `ffmpeg.ts`: never a shell, never unbounded.
 */

import { stat } from 'node:fs/promises';

import { Injectable } from '@nestjs/common';

import { EnvService } from '../../../../env/env.service.js';
import type {
  AudioFacts,
  AudioProbePort,
  AudioTranscodeRequest,
  AudioTranscoderPort,
} from '../media.types.js';
import { FFMPEG_TIMEOUT_MS, FFPROBE_TIMEOUT_MS, run } from './ffmpeg.js';
import { VideoNotReadableError } from './video.probe.js';

interface FfprobeOutput {
  format?: { duration?: string };
  streams?: { codec_type?: string; codec_name?: string }[];
}

@Injectable()
export class FfprobeAudioProbe implements AudioProbePort {
  constructor(private readonly env: EnvService) {}

  async probe(filePath: string): Promise<AudioFacts> {
    const stdout = await run(
      this.env.get('FFPROBE_PATH'),
      ['-v', 'error', '-show_format', '-show_streams', '-print_format', 'json', '-i', filePath],
      FFPROBE_TIMEOUT_MS,
    );
    return parseAudioProbe(stdout);
  }
}

/**
 * The two facts a voice note is decided on. A file with no audio stream is
 * not a voice note, and one with no readable duration cannot be held to
 * `media.max_voice_note_seconds` — both are refused, the video rule.
 */
export function parseAudioProbe(stdout: string): AudioFacts {
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(stdout) as FfprobeOutput;
  } catch {
    throw new VideoNotReadableError('ffprobe produced output that is not JSON.');
  }
  const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio');
  if (audio === undefined) throw new VideoNotReadableError('The file carries no audio stream.');
  const duration = Number(parsed.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new VideoNotReadableError('The file reports no duration.');
  }
  return { durationSeconds: duration, audioCodec: audio.codec_name ?? null };
}

@Injectable()
export class FfmpegAudioTranscoder implements AudioTranscoderPort {
  constructor(private readonly env: EnvService) {}

  async transcode(request: AudioTranscodeRequest): Promise<{ readonly bytes: number }> {
    await run(this.env.get('FFMPEG_PATH'), audioArgs(request), FFMPEG_TIMEOUT_MS);
    const size = await stat(request.outputPath);
    return { bytes: size.size };
  }
}

/** Exported so the argument list is asserted in a unit test without ffmpeg. */
export function audioArgs(request: AudioTranscodeRequest): string[] {
  return [
    '-v',
    'error',
    '-y',
    '-i',
    request.inputPath,
    '-map',
    '0:a:0',
    '-vn',
    '-map_metadata',
    '-1',
    '-ac',
    '1',
    '-c:a',
    'aac',
    '-b:a',
    `${request.bitrateKbps}k`,
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    request.outputPath,
  ];
}
