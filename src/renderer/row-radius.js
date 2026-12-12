// @ts-check
// Sidebar rows keep Codex's own hover/selection shape. A theme radius made for
// an older Codex (6px rows) drawn over 26.1209's 10px rows leaves square
// corners poking out of the native rounded box, so rows never go below it.
const roundedRowTargets = new Set([
  "sidebar.thread-row",
  "sidebar.project-row",
]);
/** @type {(target: string, themePx: number, nativeRadius: string) => string} */
export const rowRadius = (target, themePx, nativeRadius) => {
  if (!roundedRowTargets.has(target)) return `${themePx}px`;
  const native = Number.parseFloat(nativeRadius);
  return `${Number.isFinite(native) ? Math.max(themePx, native) : themePx}px`;
};
