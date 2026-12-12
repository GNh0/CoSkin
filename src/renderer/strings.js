// @ts-check
import { applicationLocale } from "./locale.js";
import { labelMessages } from "./label-messages.js";
/** @typedef {Record<string, Record<string, Record<string, string>>>} LabelDictionary */
/**
 * @param {keyof typeof labelMessages.ko} group
 * @returns {Record<string, string>}
 */
const labels = (group) =>
  new Proxy(
    {},
    {
      get: (_, key) =>
        /** @type {LabelDictionary} */ (labelMessages)[applicationLocale(document, navigator)][group][/** @type {string} */ (key)],
      ownKeys: () => Object.keys(labelMessages.ko[group]),
      getOwnPropertyDescriptor: (_, key) =>
        key in labelMessages.ko[group]
          ? { enumerable: true, configurable: true }
          : undefined,
    },
  );
export const text = labels("text");
export const targetLabels = labels("targetLabels");
export const effectLabels = labels("effectLabels");
export const layerLabels = labels("layerLabels");
export const parameterLabels = labels("parameterLabels");
export const valueLabels = labels("valueLabels");
