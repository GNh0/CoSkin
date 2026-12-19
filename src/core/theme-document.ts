import type { ThemeDocument } from "./contracts.ts";
import { validateManifest, validateTheme, capabilities } from "./engine.ts";
import { needsNewerEngine } from "./engine-version.ts";

// Validation and editing must agree about targets and effect versions.
function usedCapabilities({ theme }: ThemeDocument) {
  const used = new Set<string>();
  for (const profile of theme.profiles)
    for (const rule of profile.rules) {
      used.add("target:" + rule.target);
      for (const state of Object.values(rule.states))
        for (const effects of Object.values(state.motion?.events ?? {}))
          for (const effect of effects)
            used.add("effect:" + effect.effect + "@" + (effect.effectVersion ?? 1));
    }
  return used;
}

export function declareCapabilities(doc: ThemeDocument) {
  const prior = doc.manifest.requirements;
  const optional = new Set(prior?.optional);
  for (const key of prior?.required ?? []) optional.delete(key);
  const next = { required: [] as string[], optional: [] as string[] };
  for (const key of usedCapabilities(doc))
    (optional.has(key) ? next.optional : next.required).push(key);
  doc.manifest.requirements = next;
}

export function validateRules({ manifest, theme, assets, localOverrides }: ThemeDocument) {
  const files = Object.keys(assets ?? {});
  validateTheme(theme, files, false, new Set(manifest.requirements.optional));
  for (const [id, rules] of Object.entries(localOverrides ?? {})) {
    if (!theme.profiles.some(profile => profile.id === id)) throw Error("개별 항목의 프로필 오류");
    validateTheme({ profiles: [{ id, name: "개별 항목", rules }], customEffects: theme.customEffects }, files, true);
  }
}

export function validateThemeDocument(doc: ThemeDocument, engineVersion: string) {
  const m = validateManifest(doc.manifest);
  validateRules(doc);
  if (m.format !== "coskin.theme" || m.formatVersion !== 1 || m.entry !== "theme.json" ||
      !doc.theme.profiles.some(profile => profile.id === m.defaultProfile))
    throw Error("테마 형식 또는 기본 프로필 오류");
  if (needsNewerEngine(engineVersion, m.engine.minVersion))
    throw Error("이 테마에 필요한 엔진 버전을 지원하지 않습니다.");
  const used = usedCapabilities(doc);
  const { required, optional } = m.requirements;
  for (const key of [...required, ...optional])
    if (!used.delete(key)) throw Error("지원 기능 선언과 사용한 기능이 일치하지 않습니다.");
  if (used.size) throw Error("지원 기능 선언과 사용한 기능이 일치하지 않습니다.");
  const supported = new Set(capabilities);
  for (const def of doc.theme.customEffects ?? []) supported.add("effect:" + def.id + "@" + def.version);
  if (required.some(key => !supported.has(key))) throw Error("필수 지원 기능을 사용할 수 없습니다.");
  for (const [path, hash] of Object.entries(doc.assets)) {
    if (!/\.(png|jpe?g|gif|mp4|webm)$/.test(path)) throw Error("PNG·JPEG·GIF 이미지와 MP4·WebM 영상을 지원합니다.");
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("자산 해시 오류");
  }
  return true;
}
