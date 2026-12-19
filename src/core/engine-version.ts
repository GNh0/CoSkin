import type { Manifest } from "./contracts.ts";

export function needsNewerEngine(version: string, minimum: string): boolean {
  const current = version.split(".").map(Number);
  const required = minimum.split(".").map(Number);
  const difference = required.findIndex((part, index) => part !== current[index]);
  return difference >= 0 && required[difference] > current[difference];
}

/** Adding an older feature must never lower an existing media requirement. */
export function requireEngineVersion(manifest: Manifest, minimum: string): void {
  if (needsNewerEngine(manifest.engine.minVersion, minimum)) manifest.engine.minVersion = minimum;
}
