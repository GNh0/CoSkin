// @ts-check
// CoSkin's isolated world shares the DOM with the page. Page scripts cannot
// call the host, but they could synthesize clicks, keys or input on CoSkin's
// controls and let CoSkin's own handlers issue the request (delete, import,
// unbind, settings). Event.isTrusted cannot be forged from script, so each
// CoSkin UI root drops untrusted input in its capture phase, before any CoSkin
// handler inside it runs. The roots are closed shadow roots, so page scripts
// also cannot reach in to change values or call methods such as requestSubmit.

/** Input that can drive a CoSkin control. Focus and scroll events stay allowed. */
export const GUARDED_INPUT = Object.freeze([
  "click", "dblclick", "auxclick", "contextmenu",
  "mousedown", "mouseup", "pointerdown", "pointerup",
  "keydown", "keyup", "keypress",
  "beforeinput", "input", "change", "submit", "reset",
  "paste", "cut", "drop", "dragstart", "dragenter", "dragover", "dragend",
]);

/** @type {EventTarget | null} */
let internalClickTarget = null;

/**
 * @param {EventTarget} root
 * @param {AbortSignal} [signal]
 */
export function guardTrustedInput(root, signal) {
  /** @param {Event} event */
  const guard = (event) => {
    if (event.isTrusted) return;
    if (event.type === "click" && internalClickTarget && event.composedPath()[0] === internalClickTarget) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of GUARDED_INPUT) root.addEventListener(type, guard, { capture: true, signal });
}

/**
 * Clicks a CoSkin-owned control from CoSkin's own code (opening a file chooser
 * from a trusted button press). Only that one element passes the guard, and
 * only while its click is being dispatched.
 * @param {HTMLElement} element
 */
export function internalClick(element) {
  const previous = internalClickTarget;
  internalClickTarget = element;
  try {
    element.click();
  } finally {
    internalClickTarget = previous;
  }
}
