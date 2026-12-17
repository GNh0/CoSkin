// @ts-check
// Identifies this page document for diagnostics: the renderer bundle runs once
// per document, so a reload or navigation gets a new value. Host diagnostic
// files carry it beside the window's target id, so windows and documents never
// overwrite each other's reports.
const origin =
  typeof performance === "object" && Number.isFinite(performance.timeOrigin)
    ? Math.round(performance.timeOrigin)
    : Date.now();
const random =
  typeof crypto === "object" && typeof crypto.getRandomValues === "function"
    ? crypto.getRandomValues(new Uint32Array(1))[0]
    : Math.floor(Math.random() * 0xffffffff);
export const documentGeneration = origin.toString(36) + "-" + random.toString(36);
