/**
 * What is in this video file?
 *
 * `ffprobe -show_format -show_streams -print_format json`, parsed to the four
 * facts a decision is made on. Everything else ffprobe reports is deliberately
 * dropped: a probe result that carried the whole container description would
 * invite code to branch on a codec profile somewhere far from here.
 *
 * The duration is read from the *format* rather than the video stream, because
 * a stream's `duration` is absent in several containers that report the
 * format's correctly — and `media.max_video_duration_seconds` failing open on
 * an absent field is how a two-hour upload gets transcoded.
 */

import { Injectable } from '@nestjs/common';

import { EnvService } from '../../../../env/env.service.js';
import type { VideoFacts, VideoProbePort } from '../media.types.js';
import { FFPROBE_TIMEOUT_MS, run } from './ffmpeg.js';

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface FfprobeOutput {
  format?: { duration?: string };
  streams?: FfprobeStream[];
}

export class VideoNotReadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoNotReadableError';
  }
}

@Injectable()
export class FfprobeVideoProbe implements VideoProbePort {
  constructor(private readonly env: EnvService) {}

  async probe(filePath: string): Promise<VideoFacts> {
    const stdout = await run(
      this.env.get('FFPROBE_PATH'),
      [
        '-v',
        'error',
        '-show_format',
        '-show_streams',
        '-print_format',
        'json',
        // `-i` last, so a path that begins with a dash is still a path.
        '-i',
        filePath,
      ],
      FFPROBE_TIMEOUT_MS,
    );

    return parseProbe(stdout);
  }
}

/** Exported so the parsing is testable without a binary. */
export function parseProbe(stdout: string): VideoFacts {
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(stdout) as FfprobeOutput;
  } catch {
    throw new VideoNotReadableError('ffprobe produced output that is not JSON.');
  }

  const video = parsed.streams?.find((stream) => stream.codec_type === 'video');
  if (!video) throw new VideoNotReadableError('The file carries no video stream.');

  const duration = Number(parsed.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    // A container with no readable duration cannot be checked against
    // `media.max_video_duration_seconds`, and an unbounded transcode is
    // exactly what that limit exists to prevent. So it is refused.
    throw new VideoNotReadableError('The file reports no duration.');
  }

  const width = video.width ?? 0;
  const height = video.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new VideoNotReadableError('The video stream reports no dimensions.');
  }

  return {
    durationSeconds: duration,
    width,
    height,
    videoCodec: video.codec_name ?? null,
    audioCodec:
      parsed.streams?.find((stream) => stream.codec_type === 'audio')?.codec_name ?? null,
  };
}
