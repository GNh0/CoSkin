// @ts-check
import rows from "../../assets/locales/label.json" with { type: "json" };
import { translations } from "./locale.js";

const effectLabels = translations(rows.effectLabels);
const layerLabels = translations(rows.layerLabels);
const parameterLabels = translations(rows.parameterLabels);
const targetLabels = translations(rows.targetLabels);
const text = translations(rows.text);
const valueLabels = translations(rows.valueLabels);

/** @param {import("./locale.js").Locale} language */
const labels = language => ({
  effectLabels: effectLabels[language],
  layerLabels: layerLabels[language],
  parameterLabels: parameterLabels[language],
  targetLabels: targetLabels[language],
  text: text[language],
  valueLabels: valueLabels[language],
});
export const labelMessages = { ko: labels("ko"), en: labels("en"), ja: labels("ja"), "zh-CN": labels("zh-CN") };
