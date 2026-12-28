// @ts-check
// Codex DOM vocabulary for modules that sit below the adapter. Selectors come
// from the app profile's "paint" section; a module that receives the
// compatibility profile uses the version-selected profile (profile.paint),
// otherwise the latest bundled one.
import { latestAppProfile } from "./app-profiles.js";

// Shared exclusions. A pane must never reveal a background through controls
// or the content of a hosted app.
export const ownedSelector = "[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition]";
export const protectedFooterSelector = ownedSelector +
  ',iframe,webview,[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],[popover]';
export const protectedContent = protectedFooterSelector +
  ',article,pre,canvas,video,input,textarea,[contenteditable="true"],.monaco-editor,.cm-editor';

export const codexProfile = latestAppProfile("openai.codex.desktop");
export const defaultPaint = codexProfile.paint;
/** @type {(profile: { paint?: import("./app-profiles.js").ProfilePaint } | null | undefined) => import("./app-profiles.js").ProfilePaint} */
export const paintOf = (profile) => profile?.paint || defaultPaint;
/**
 * Join selector lists, skipping empty parts.
 * @param {...(string | false | null | undefined)} parts
 */
export const selectors = (...parts) => parts.filter(Boolean).join(",");
