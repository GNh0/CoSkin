// @ts-check
import rows from "../../assets/locales/appearance.json" with { type: "json" };
import { applicationLocale, translations } from "./locale.js";

const messages = translations(rows);
/**
 * @param {keyof typeof messages.ko} key
 * @param {Record<string, unknown>} [values]
 */
export const appearanceText = (key, values = {}) =>
  messages[applicationLocale(document, navigator)][key].replace(
    /\{(\w+)\}/g,
    (_, /** @type {string} */ name) => String(values[name] ?? ""),
  );
