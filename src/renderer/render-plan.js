import { resolve } from "../core/engine.ts";

// Pure calculation: native discovery, typography sampling and DOM changes belong to their owners.
export function renderPlan(profiles, target, flags, { replay = false, svgCount = 0 } = {}) {
  const final = resolve(profiles, target.target, target.item, flags);
  const nativeEffects = Object.values(final.motion?.events || {}).flat().some(
    (effect) => effect.layer === "text" || (effect.layer === "icon" && svgCount === 1),
  );
  const trigger = final.motion?.trigger;
  const active = !trigger || trigger === "always" || replay || (trigger !== "click" && flags[trigger]);
  return { target, final, flags, active, activeMotion: active ? final.motion : { mode: "none" },
    decorated: !!(final.style && Object.values(final.style).some(Boolean)) || nativeEffects };
}
