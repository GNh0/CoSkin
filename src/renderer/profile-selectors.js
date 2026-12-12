// @ts-check
// Codex DOM vocabulary for modules that sit below the adapter. Selectors come
// from the app profile's "paint" section; a module that receives the
// compatibility profile uses the version-selected profile (profile.paint),
// otherwise the latest bundled one.
import { latestAppProfile } from "./app-profiles.js";

export const codexProfile = latestAppProfile("openai.codex.desktop");
export const defaultPaint = codexProfile.paint;
/** @type {(profile: { paint?: import("./app-profiles.js").ProfilePaint } | null | undefined) => import("./app-profiles.js").ProfilePaint} */
export const paintOf = (profile) => profile?.paint || defaultPaint;
/**
 * Join selector lists, skipping empty parts.
 * @param {...(string | false | null | undefined)} parts
 */
export const selectors = (...parts) => parts.filter(Boolean).join(",");
