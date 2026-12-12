// @ts-check
import { defaultPaint } from "./profile-selectors.js";

const movingRows = new Set([
  "sidebar.project-row",
  "sidebar.thread-row",
  "sidebar.thread-preview",
]);

// Fixed surfaces keep their GIF clock. Only moving sidebar rows are deferred.
// This decision needs no geometry or computed style reads.
/** @typedef {{ target: string, el: Node }} ScrollMediaTarget */
/**
 * @param {any} eventTarget event.target: an Element, a Text node, or nothing
 * @returns {Element | null | undefined}
 */
export function sidebarForScroll(eventTarget) {
  const element = eventTarget?.closest
    ? eventTarget
    : eventTarget?.parentElement;
  return element?.closest?.(defaultPaint.sidebarDefault);
}

/**
 * @param {ScrollMediaTarget} target
 * @param {Element | null | undefined} sidebar
 */
export function pauseMediaForSidebarScroll(target, sidebar) {
  return movingRows.has(target.target) && !!sidebar?.contains(target.el);
}

/**
 * @param {ScrollMediaTarget} target
 * @param {EventTarget | null | undefined} eventTarget
 */
export function pauseMediaForScroll(target, eventTarget) {
  return (
    movingRows.has(target.target) &&
    pauseMediaForSidebarScroll(target, sidebarForScroll(eventTarget))
  );
}
