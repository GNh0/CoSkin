// @ts-check
import { latestAppProfile } from "./app-profiles.js";

// Exact application strings observed in the supported Codex locale bundles
// (since 26.924.20706). They identify incoming Codex controls and now live in
// the app profile's "labels"; CoSkin UI translations live in messages.
const profile = latestAppProfile("openai.codex.desktop");
export const nativeControlNames = Object.freeze(
  Object.fromEntries(
    Object.entries(profile.labels).filter(([name]) => profile.targets[name]),
  ),
);
