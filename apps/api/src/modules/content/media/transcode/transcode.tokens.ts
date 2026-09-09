/**
 * The two ports the transcode service depends on.
 *
 * Tokens rather than classes for the reason `MODERATION_PIPELINE` is one: the
 * implementations spawn ffmpeg, and a unit test of "a clip over the duration
 * cap is rejected" should not need a binary. Their own file so that binding a
 * fake does not mean importing the real one.
 */

export const VIDEO_PROBE = Symbol('VIDEO_PROBE');
export const VIDEO_TRANSCODER = Symbol('VIDEO_TRANSCODER');
