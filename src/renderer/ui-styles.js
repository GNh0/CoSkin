// @ts-check
import { pageStyles } from "./page-styles.js";
/** @type {CSSStyleSheet | undefined} */
let sheet;
/** @param {ShadowRoot | Document} shadow */
export function adoptUiStyles(shadow) {
  sheet ||= new CSSStyleSheet();
  if (!sheet.cssRules.length) sheet.replaceSync(pageStyles);
  shadow.adoptedStyleSheets = [sheet];
}
