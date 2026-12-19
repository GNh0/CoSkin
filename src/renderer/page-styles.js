// @ts-check
import mark from "../../assets/mark.webp";
export { mark };
import baseStyles from "./page.css";
import panelStyles from "./panel-design.css";
import libraryStyles from "./library-design.css";
import detailNavigationStyles from "./detail-navigation.css";

export const pageStyles =
  `:host{--brand-mark:url("${mark}")}\n` +
  baseStyles +
  "\n" +
  panelStyles +
  "\n" +
  libraryStyles +
  "\n" +
  detailNavigationStyles;
