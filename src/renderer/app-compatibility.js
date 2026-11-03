const FORMAT = "coskin.app-compatibility";
const APP = "openai.codex.desktop";
export const defaultCompatibility = Object.freeze({
  shell: Object.freeze({
    enabled: true,
    minCoverage: 0.85,
    maxDepth: 20,
    maxNodes: 128,
  }),
  pseudo: Object.freeze({ enabled: true, minCoverage: 0.85 }),
  composerMask: Object.freeze({ enabled: true, maxFadePx: 128 }),
  anchors: Object.freeze([]),
  protect: Object.freeze([]),
  messageAnchors: Object.freeze([]),
  surfaceFixes: Object.freeze([]),
});

function freezeProfile(value) {
  for (const part of Object.values(value)) Object.freeze(part);
  return Object.freeze(value);
}
function fields(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("호환 규칙 형식 오류");
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw Error("지원하지 않는 호환 규칙: " + key);
}
function version(value) {
  if (typeof value !== "string" || !/^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(value))
    throw Error("앱 호환 버전 오류");
  const parts = value.split(".").map(Number);
  if (parts.some((n) => n > 65535)) throw Error("앱 호환 버전 범위 오류");
  return [...parts, ...Array(4 - parts.length).fill(0)];
}
function compare(a, b) {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
function locators(value) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 16)
    throw Error("호환 표식 개수 제한");
  for (const locator of value) {
    fields(locator, ["tag", "attribute", "value", "classToken"]);
    if (
      locator.tag !== undefined &&
      !["div", "main", "section", "aside"].includes(locator.tag)
    )
      throw Error("호환 표식 요소 오류");
    if (locator.classToken !== undefined) {
      if (
        typeof locator.classToken !== "string" ||
        !/^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$/.test(locator.classToken) ||
        locator.attribute !== undefined ||
        locator.value !== undefined
      )
        throw Error("호환 표식 클래스 오류");
      continue;
    }
    if (
      typeof locator.attribute !== "string" ||
      !/^data-[a-z][a-z0-9-]{0,63}$/.test(locator.attribute)
    )
      throw Error("호환 표식 속성 오류");
    if (
      locator.value !== undefined &&
      (typeof locator.value !== "string" ||
        !/^[a-zA-Z0-9_.:-]{1,64}$/.test(locator.value))
    )
      throw Error("호환 표식 값 오류");
  }
}
export function locatorSelector(locator) {
  if (locator.classToken) return (locator.tag || "") + "." + locator.classToken;
  return (
    (locator.tag || "") +
    "[" +
    locator.attribute +
    (locator.value === undefined ? "" : '="' + locator.value + '"') +
    "]"
  );
}
export function validateCompatibilityHotfix(value) {
  if (value === null) return null;
  fields(value, [
    "format",
    "formatVersion",
    "id",
    "appId",
    "minAppVersion",
    "maxAppVersion",
    "strategies",
    "anchors",
    "protect",
    "messageAnchors",
    "surfaceFixes",
  ]);
  if (
    value.format !== FORMAT ||
    value.formatVersion !== 1 ||
    value.appId !== APP ||
    typeof value.id !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value.id || "")
  )
    throw Error("앱 호환 핫픽스 계약 오류");
  if (compare(version(value.minAppVersion), version(value.maxAppVersion)) > 0)
    throw Error("앱 호환 버전 순서 오류");
  if (value.strategies !== undefined) {
    fields(value.strategies, ["shell", "pseudo", "composerMask"]);
    for (const [name, strategy] of Object.entries(value.strategies)) {
      const numbers =
        name === "shell"
          ? { minCoverage: [0.75, 1], maxDepth: [2, 24], maxNodes: [16, 160] }
          : name === "pseudo"
            ? { minCoverage: [0.75, 1] }
            : { maxFadePx: [32, 192] };
      fields(strategy, ["enabled", ...Object.keys(numbers)]);
      if (
        strategy.enabled !== undefined &&
        typeof strategy.enabled !== "boolean"
      )
        throw Error("호환 전략 활성 값 오류");
      for (const [key, [min, max]] of Object.entries(numbers))
        if (
          strategy[key] !== undefined &&
          (typeof strategy[key] !== "number" ||
            !Number.isFinite(strategy[key]) ||
            strategy[key] < min ||
            strategy[key] > max ||
            (key !== "minCoverage" && !Number.isInteger(strategy[key])))
        )
          throw Error("호환 전략 범위 오류: " + key);
    }
  }
  locators(value.anchors);
  locators(value.protect);
  locators(value.messageAnchors);
  if (value.surfaceFixes !== undefined) {
    if (!Array.isArray(value.surfaceFixes) || value.surfaceFixes.length > 16)
      throw Error("호환 표면 수정 개수 제한");
    for (const fix of value.surfaceFixes) {
      fields(fix, ["locator", "clear"]);
      locators([fix.locator]);
      if (
        !Array.isArray(fix.clear) ||
        !fix.clear.length ||
        fix.clear.length > 4 ||
        new Set(fix.clear).size !== fix.clear.length ||
        fix.clear.some(
          (key) =>
            !["background", "backgroundImage", "border", "shadow"].includes(
              key,
            ),
        )
      )
        throw Error("지원하지 않는 표면 수정 속성");
    }
  }
  return structuredClone(value);
}

// Owns one immutable policy generation. Discovery and painting have separate lifetimes.
export class AppCompatibility {
  constructor(appVersion, hotfix = null) {
    this.appVersion = appVersion;
    this.generation = 0;
    this.update(hotfix);
  }
  update(hotfix) {
    if (this.disposed) throw Error("종료된 앱 호환 세션입니다.");
    const candidate = validateCompatibilityHotfix(hotfix);
    let applicable = false;
    try {
      const current = version(this.appVersion);
      applicable =
        !!candidate &&
        compare(current, version(candidate.minAppVersion)) >= 0 &&
        compare(current, version(candidate.maxAppVersion)) <= 0;
    } catch {
      /* Unknown app versions use guarded automatic discovery. */
    }
    const selected = applicable ? candidate : null;
    this.profile = freezeProfile({
      shell: { ...defaultCompatibility.shell, ...selected?.strategies?.shell },
      pseudo: {
        ...defaultCompatibility.pseudo,
        ...selected?.strategies?.pseudo,
      },
      composerMask: {
        ...defaultCompatibility.composerMask,
        ...selected?.strategies?.composerMask,
      },
      anchors: selected?.anchors?.map(locatorSelector) || [],
      protect: selected?.protect?.map(locatorSelector) || [],
      messageAnchors: selected?.messageAnchors?.map(locatorSelector) || [],
      surfaceFixes:
        selected?.surfaceFixes?.map((fix) =>
          Object.freeze({
            selector: locatorSelector(fix.locator),
            clear: Object.freeze([...fix.clear]),
          }),
        ) || [],
    });
    this.hotfix = candidate;
    this.applicable = applicable;
    this.generation++;
    return this.diagnostics();
  }
  diagnostics() {
    return {
      appVersion: this.appVersion,
      hotfix: this.hotfix?.id || null,
      applicable: this.applicable,
      generation: this.generation,
      disposed: !!this.disposed,
    };
  }
  dispose() {
    this.disposed = true;
  }
}
