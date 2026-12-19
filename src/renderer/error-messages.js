// @ts-check
import rows from "../../assets/locales/error.json" with { type: "json" };
import { applicationLocale, translations } from "./locale.js";

const errors = translations(rows);
/**
 * @param {{ code?: string, message: string, line?: number, column?: number }} error
 * @returns {string}
 */
export function localizedFailure(error) {
  const locale = applicationLocale(document, navigator);
  // Detailed host validation messages are currently authored in Korean; preserve them only in that locale.
  if (locale === "ko" && error.code === "validation") return error.message;
  const table = /** @type {Record<string, string>} */ (errors[locale]);
  return (table[error.code ?? ""] || errors[locale].unexpected)
    .replace("{line}", String(error.line ?? 1))
    .replace("{column}", String(error.column ?? 1));
}
export { errors };
