// @ts-check
import rows from "../../assets/locales/ui.json" with { type: "json" };
import { panelMessages } from "./panel-messages.js";
import { controlMessages } from "./control-messages.js";
import { applicationLocale, translations } from "./locale.js";

export const messages = translations(rows);
/** @typedef {Record<string, Record<string, string>>} Dictionary */
/**
 * @param {string} locale
 * @param {string} key
 * @returns {string | undefined}
 */
const lookup = (locale, key) =>
  key.startsWith("panel.")
    ? /** @type {Dictionary} */ (panelMessages)[locale]?.[key.slice(6)]
    : key.startsWith("control.")
      ? /** @type {Dictionary} */ (controlMessages)[locale]?.[key.slice(8)]
      : /** @type {Dictionary} */ (messages)[locale]?.[key];
const reportedMissing = new Set();
/**
 * @param {string} key
 * @param {Record<string, unknown>} [values]
 * @returns {string}
 */
export function t(key, values = {}) {
  const locale = applicationLocale(document, navigator);
  // A missing translation must not take the whole page down with it: fall back
  // to English, then Korean, then the key, and report it once.
  let value = lookup(locale, key);
  if (value === undefined) {
    value = lookup("en", key) ?? lookup("ko", key) ?? key;
    if (!reportedMissing.has(locale + ":" + key)) {
      reportedMissing.add(locale + ":" + key);
      console.warn("CoSkin: missing UI message", locale, key);
    }
  }
  return value.replace(/\{(\w+)\}/g, (_, /** @type {string} */ name) => String(values[name] ?? ""));
}
