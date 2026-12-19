// @ts-check
import { t } from "./messages.js";
/**
 * @template {string} K
 * @param {K} tag
 * @param {Record<string, any>} [attributes] `on*` keys take listeners, `text` sets textContent.
 * @param {(Node | string)[]} [children]
 * @returns {K extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[K] : HTMLElement}
 */
export const h = (tag, attributes = {}, children = []) => {
  const element = /** @type {K extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[K] : HTMLElement} */ (document.createElement(tag));
  for (const [key, value] of Object.entries(attributes)) {
    if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else if (key === "text") element.textContent = value;
    else element.setAttribute(key, value);
  }
  element.append(...children);
  return element;
};
export function busyImage() {
  return h("div", {
    class: "thumb",
    text: t("loadingPreview"),
    role: "img",
    "aria-label": t("loadingPreview"),
  });
}
const iconPaths = {
  star: "M12 3l2.8 5.8 6.4.9-4.6 4.5 1.1 6.4L12 17.6l-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
  collection: "M5 18l-1 .2Q2 18.5 2 16.5L1 6q0-2 2-2l11-1q2-.1 2 2M8 8h12q2 0 2 2v9q0 2-2 2H8q-2 0-2-2v-9q0-2 2-2ZM7 18l5-5 4 4 2-2 4 4M18 11.5h.01",
  image: "M3 3h18v18H3zM3 17l6-6 4 4 3-3 5 5M8 7h.01",
  sparkles:
    "M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5zM20 3v4M18 5h4",
  sliders: "M3 7h3m5 0h10M3 17h10m5 0h3M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  upload: "M12 16V3M7 8l5-5 5 5M4 15v4q0 2 2 2h12q2 0 2-2v-4",
  playback: "M4 3h16q2 0 2 2v11q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M10 7l5 3.5-5 3.5zM8 21h8",
  storage: "M2 14l3-9h14l3 9v4q0 2-2 2H4q-2 0-2-2v-4h20M6 17h.1M9 17h.1",
  refresh: "M21 10a9 9 0 0 0-15-5L3 8m0-5v5h5m-5 6a9 9 0 0 0 15 5l3-3m0 5v-5h-5",
  close: "M6 6l12 12M18 6L6 18",
  play: "M8 5l11 7-11 7z",
  stop: "M6 6h12v12H6z",
  search: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  folder: "M3 7V4h6l3 3h9v13H3z",
  home: "M3 11l9-8 9 8M5 10v11h14V10M9 21v-7h6v7",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list: "M8 5h13M8 12h13M8 19h13M3 5h.01M3 12h.01M3 19h.01",
  tree: "M4 3v15h5M4 8h5M10 5h10v6H10zM10 15h10v6H10z",
  sidebar: "M3 3h18v18H3zM9 3v18",
  chevron: "M9 5l7 7-7 7",
  back: "M14 5l-7 7 7 7",
  forward: "M10 5l7 7-7 7",
  up: "M5 14l7-7 7 7",
  plus: "M12 4v16M4 12h16",
  check: "M4 12l5 5L20 6",
  pencil: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  download: "M12 4v11M7 10l5 5 5-5M4 20h16",
  settings:
    "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7zM10 2h4l.8 2.7 2 .9 2.5-1.1 2.1 3.6-2.1 2V14l2.1 2-2.1 3.6-2.5-1.1-2 .9L14 22h-4l-.8-2.6-2-.9-2.5 1.1L2.6 16l2.1-2v-3.9l-2.1-2 2.1-3.6 2.5 1.1 2-.9z",
};
/** @param {keyof typeof iconPaths} name */
export function icon(name) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  element.setAttribute("viewBox", "0 0 24 24");
  element.setAttribute("width", "18");
  element.setAttribute("height", "18");
  element.setAttribute("fill", "none");
  element.setAttribute("stroke", "currentColor");
  // Dot glyphs need a heavier stroke to read at 18px.
  element.setAttribute("stroke-width", name === "more" ? "3" : "1.6");
  element.setAttribute("stroke-linecap", "round");
  element.setAttribute("stroke-linejoin", "round");
  element.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(element.namespaceURI, "path");
  path.setAttribute("d", iconPaths[name]);
  element.append(path);
  return element;
}

/** @param {HTMLButtonElement} button @param {keyof typeof iconPaths} name */
export function withIcon(button, name) {
  button.setAttribute("data-symbol", name);
  button.append(icon(name));
  return button;
}

/**
 * @param {import("./panel.js").Panel} panel
 * @param {Parameters<typeof icon>[0]} name
 * @param {string} label
 * @param {() => unknown} run
 */
export const iconButton = (panel, name, label, run) => {
  const button = panel.button("", run);
  button.className = "icon-button";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(icon(name));
  return button;
};
