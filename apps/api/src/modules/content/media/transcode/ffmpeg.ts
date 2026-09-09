/**
 * ffmpeg and ffprobe, spawned.
 *
 * Two rules this file exists to hold:
 *
 *  - **Never a shell.** `spawn(binary, [...args])` with `shell: false` (the
 *    default), so a filename, a caption or a key can never be parsed as a
 *    command. Every path handed to ffmpeg here is one this process built from a
 *    uuid, but the argument-array form is what makes that a property of the
 *    code rather than of the current callers.
 *  - **Never unbounded.** A malformed container can make ffmpeg sit forever;
 *    a job that never returns holds a BullMQ worker slot until the process is
 *    restarted. So every spawn has a timeout and is killed by it.
 *
 * Both binaries come from `FFMPEG_PATH` / `FFPROBE_PATH`, which default to the
 * names on `PATH`. Only the `api-worker` image installs them — `api-core`
 * accepts a video and enqueues it, and never spawns anything.
 */

import { spawn } from 'node:child_process';

/** Generous: a 3-minute 1080p source on a busy shared core is minutes of work. */
export const FFMPEG_TIMEOUT_MS = 15 * 60 * 1_000;
/** A probe reads headers. Anything slower is a file that will not transcode either. */
export const FFPROBE_TIMEOUT_MS = 30 * 1_000;

export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'FfmpegError';
  }
}

/**
 * Run one binary to completion and return its stdout.
 *
 * `stderr` is captured but **bounded**: ffmpeg writes a progress line per
 * second, and a fifteen-minute transcode whose stderr was accumulated in full
 * would be megabytes of string kept only to be thrown away. The tail is what a
 * failure needs.
 */
export async function run(
  binary: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-8_192);
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      // ENOENT here means the binary is not in this image. Said plainly,
      // because "spawn ffmpeg ENOENT" in a worker log is otherwise a
      // twenty-minute detour into the Dockerfile.
      reject(
        new FfmpegError(
          `Could not run "${binary}": ${error.message}. Only the api-worker image installs ffmpeg.`,
          null,
          stderr,
        ),
      );
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new FfmpegError(`"${binary}" exceeded ${timeoutMs}ms and was killed.`, code, stderr),
        );
        return;
      }
      if (code !== 0) {
        reject(new FfmpegError(`"${binary}" exited with code ${String(code)}.`, code, stderr));
        return;
      }
      resolve(stdout);
    });
  });
}
