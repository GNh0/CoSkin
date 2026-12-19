// @ts-check
/** @typedef {"ko" | "ja" | "zh-CN" | "en"} Locale */
/**
 * Supported application locales. Chinese variants intentionally fall back to Simplified Chinese.
 * @param {unknown} value
 * @returns {Locale}
 */
export function normalizeLocale(value) {
  const language = String(value || "")
    .replaceAll("_", "-")
    .toLowerCase();
  if (language.startsWith("ko")) return "ko";
  if (language.startsWith("ja")) return "ja";
  if (language.startsWith("zh")) return "zh-CN";
  return "en";
}
/**
 * @param {Document} document
 * @param {Navigator} navigator
 */
export function applicationLocale(document, navigator) {
  return normalizeLocale(
    document.documentElement.lang || navigator.language || "en",
  );
}
/**
 * @param {Document} document
 * @param {Navigator} navigator
 * @param {(locale: Locale) => void} onChange
 */
export function observeApplicationLocale(document, navigator, onChange) {
  let current = applicationLocale(document, navigator);
  const observer = new MutationObserver(() => {
    const next = applicationLocale(document, navigator);
    if (next !== current || document.documentElement.dataset.theme) {
      current = next;
      onChange(next);
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["lang", "data-theme"],
  });
  return { current, dispose: () => observer.disconnect() };
}

/**
 * Each catalog row contains Korean, English, Japanese and Simplified Chinese.
 * @template {string} K
 * @param {Record<K, string[]>} rows
 * @returns {Record<Locale, Record<K, string>>}
 */
export function translations(rows) {
  const result = /** @type {Record<Locale, Record<K, string>>} */ ({ ko: {}, en: {}, ja: {}, "zh-CN": {} });
  for (const key of /** @type {K[]} */ (Object.keys(rows))) {
    const row = rows[key];
    if (row.length !== 4 || row.some(value => typeof value !== "string"))
      throw new Error("Invalid locale row " + key);
    [result.ko[key], result.en[key], result.ja[key], result["zh-CN"][key]] = row;
  }
  return result;
}
