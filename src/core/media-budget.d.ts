/** Decoded media fields the memory budget reads (see renderer/media.js DecodedMedia). */
export interface BudgetedMedia {
  width: number;
  height: number;
  frames: ArrayLike<unknown>;
  videoUrl?: string;
  encodedBytes?: number;
}
export const mediaCacheLimits: Readonly<{
  standard: number;
  uhdVideo: number;
  largeVideo: number;
  assets: number;
}>;
export function mediaMemoryBytes(media: BudgetedMedia): number;
export function mediaCacheBudget(
  incoming: BudgetedMedia | null | undefined,
  active: Iterable<BudgetedMedia | null | undefined>,
): number;
