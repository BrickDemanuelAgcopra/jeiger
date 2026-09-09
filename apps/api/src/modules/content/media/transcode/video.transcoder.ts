/**
 * One MP4 and one poster frame, from whatever was uploaded.
 *
 * The output is deliberately conservative rather than clever: H.264 `high`
 * profile with `yuv420p` and AAC audio in an MP4 with `+faststart`. That
 * combination plays in every browser and on every phone JEIGER targets, which
 * matters more here than a few percent of bitrate — a video nobody can play is
 * worse than a slightly larger one.
 *
 * Three caps, all from config:
 *  - `media.video_max_height` scales the output down and **never up**
 *    (`min(ih,H)` in the filter, so a 480p source stays 480p);
 *  - `media.video_max_bitrate_kbps` is enforced as `-maxrate` plus a `-bufsize`
 *    of twice that, which is what actually bounds the peak — `-b:v` alone is a
 *    target the encoder is free to exceed;
 *  - `media.video_poster_second` is where the still comes from, clamped by the
 *    caller to the clip's own duration so a short clip still gets one.
 *
 * The scale filter forces even dimensions (`/2*2`). libx264 with yuv420p
 * refuses an odd width or height, and "height not divisible by 2" is the single
 * most common way a transcode of a phone video fails.
 */

import { stat } from 'node:fs/promises';

import { Injectable } from '@nestjs/common';
import sharp from 'sharp';

import { EnvService } from '../../../../env/env.service.js';
import type { TranscodeRequest, TranscodeResult, VideoTranscoderPort } from '../media.types.js';
import { FFMPEG_TIMEOUT_MS, run } from './ffmpeg.js';

@Injectable()
export class FfmpegVideoTranscoder implements VideoTranscoderPort {
  constructor(private readonly env: EnvService) {}

  async transcode(request: TranscodeRequest): Promise<TranscodeResult> {
    const binary = this.env.get('FFMPEG_PATH');

    await run(binary, mp4Args(request), FFMPEG_TIMEOUT_MS);
    await run(binary, posterArgs(request), FFMPEG_TIMEOUT_MS);

    const [mp4Size, poster] = await Promise.all([
      stat(request.outputPath),
      sharp(request.posterPath).metadata(),
    ]);
    const posterSize = await stat(request.posterPath);

    const height = Math.min(request.maxHeight, poster.height ?? request.maxHeight);
    return {
      mp4: {
        bytes: mp4Size.size,
        width: poster.width ?? 0,
        height,
      },
      poster: {
        bytes: posterSize.size,
        width: poster.width ?? 0,
        height: poster.height ?? 0,
      },
    };
  }
}

/** Exported so the argument list is asserted in a unit test without ffmpeg. */
export function mp4Args(request: TranscodeRequest): string[] {
  return [
    '-v',
    'error',
    '-y',
    '-i',
    request.inputPath,
    '-vf',
    `scale=-2:'min(ih,${request.maxHeight})':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`,
    '-c:v',
    'libx264',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'medium',
    '-crf',
    '23',
    '-maxrate',
    `${request.maxBitrateKbps}k`,
    // Twice the ceiling: the buffer is what turns `-maxrate` into a real bound
    // rather than a suggestion the encoder averages towards.
    '-bufsize',
    `${request.maxBitrateKbps * 2}k`,
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    // Moves the index to the front, so the file starts playing before it has
    // finished downloading. Without it a CDN-served MP4 buffers to the end.
    '-movflags',
    '+faststart',
    request.outputPath,
  ];
}

export function posterArgs(request: TranscodeRequest): string[] {
  return [
    '-v',
    'error',
    '-y',
    // Before `-i`: seeking on the input is a keyframe jump rather than a decode
    // of everything up to that point, which on a three-minute clip is the
    // difference between milliseconds and tens of seconds.
    '-ss',
    request.posterSecond.toFixed(3),
    '-i',
    request.inputPath,
    '-frames:v',
    '1',
    '-vf',
    `scale=-2:'min(ih,${request.maxHeight})'`,
    request.posterPath,
  ];
}
