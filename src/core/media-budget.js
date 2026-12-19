import { MEDIA_LIMITS } from "./media-limits.js";

export const mediaCacheLimits = Object.freeze({
  standard: 128 * 1024 * 1024,
  uhdVideo: 256 * 1024 * 1024,
  largeVideo: 768 * 1024 * 1024,
  assets: 64,
});

export function mediaMemoryBytes(media) {
  return (
    media.width *
      media.height *
      (media.videoUrl ? 4 : media.frames.length) *
      4 +
    (media.encodedBytes || 0)
  );
}

export function mediaCacheBudget(incoming, active) {
  // Only current or incoming videos can raise the cap during a transition.
  const budget = media => !media?.videoUrl ? mediaCacheLimits.standard
    : media.encodedBytes > MEDIA_LIMITS.bytes ? mediaCacheLimits.largeVideo
    : media.width * media.height >= 3840 * 2160 ? mediaCacheLimits.uhdVideo : mediaCacheLimits.standard;
  let limit = budget(incoming);
  for (const media of active) {
    if (limit === mediaCacheLimits.largeVideo) break;
    limit = Math.max(limit, budget(media));
  }
  return limit;
}
