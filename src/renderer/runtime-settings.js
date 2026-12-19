// @ts-check
import { h, withIcon } from "./components.js";
import { t } from "./messages.js";
import { text } from "./strings.js";
import { appearanceText } from "./appearance-messages.js";
import { applicationLocale } from "./locale.js";

/** @typedef {import("./panel.js").Panel} Panel */
/**
 * @typedef {{
 *   assetStorage?: { defaultPath: string, currentPath: string, usedBytes: number, available?: boolean },
 *   assetStoragePath?: string | null,
 *   maxConnectedWindows?: number, maxPlayingWindows?: number, hideStartGreeting?: boolean,
 *   [key: string]: unknown
 * }} RuntimeSettings
 */
/** @param {string} key @param {Record<string, unknown>} [values] */
const label = (key, values) => t("control.runtime" + key, values);

/** @param {number} bytes */
export function storageBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return bytes.toLocaleString(applicationLocale(document, navigator), { maximumFractionDigits: 1 }) + " " + units[i];
}

/** @param {string} title @param {string} help @param {HTMLElement} input */
function row(title, help, input) {
  input.setAttribute("aria-label", title);
  return h("label", { class: "panel-setting-row" }, [
    h("div", {}, [h("strong", { text: title }), h("p", { text: help })]), input,
  ]);
}

/** @param {Panel} panel @param {HTMLElement} page @param {HTMLInputElement} path @param {() => void} onChange */
function storageFields(panel, page, path, onChange) {
  const storage = panel.runtimeSettings?.assetStorage;
  const actions = h("div", { class: "panel-actions" });
  /** @param {string} value */
  const setPath = value => {
    path.value = value;
    onChange();
  };
  if (panel.c.summary?.assetStoragePickerAvailable)
    actions.append(panel.button(label("StorageChoose"), async () => {
      const result = await panel.c.request("asset-storage-pick", { initialPath: path.value.trim() || null });
      if (!result.cancelled && typeof result.path === "string") setPath(result.path);
    }));
  actions.append(panel.button(label("StorageDefault"), () => setPath("")));
  page.append(
    h("p", { class: "panel-section-help", text: label("StorageHelp") }),
    h("div", { class: "panel-storage-meta" }, [
      h("strong", { text: label("StorageUsed", { size: storageBytes(storage.usedBytes) }) }),
      h("p", { text: label("StorageCurrent", { path: storage.currentPath }), title: storage.currentPath }),
    ]),
  );
  if (storage.available === false)
    page.append(h("p", { class: "panel-storage-warning", text: label("StorageUnavailable"), role: "status" }));
  page.append(h("label", { class: "panel-field" }, [
    h("span", { class: "panel-field-label", text: label("StoragePath") }), path,
  ]), actions);
}

/** @param {Panel} panel @param {HTMLElement} page */
function updateFields(panel, page) {
  /** @param {{ status: string, version?: string }} update */
  const message = update => label("Update" + update.status, { version: update.version });
  const update = panel.updateStatus ?? { status: "idle" };
  /** @param {string} operation */
  const run = operation => async () => {
    if (operation === "runtime-update-apply" && panel.runtimeSettingsDraft) return;
    panel.updateRequesting = true;
    try {
      const result = await panel.c.request(operation);
      panel.updateStatus = result;
      panel.notify(message(result));
    } finally {
      panel.updateRequesting = false;
    }
  };
  const actions = h("div", { class: "panel-actions" }, [
    panel.button(label("CheckUpdates"), run("runtime-update-check")),
  ]);
  page.append(h("p", { text: message(update), role: "status" }), actions);
  if (update.status === "ready" || update.status === "deferred") {
    const install = panel.button(label("InstallUpdate"), run("runtime-update-apply"));
    actions.append(install);
    return install;
  }
}

/** @param {Panel} panel @param {Element} section */
export function settingsPage(panel, section) {
  const current = /** @type {RuntimeSettings} */ (panel.runtimeSettings);
  /** @type {RuntimeSettings} */
  const values = { ...current, ...panel.runtimeSettingsDraft };
  const title = label("Title");
  const nav = h("nav", { class: "settings-nav", "aria-label": title });
  const content = h("div", { class: "settings-content" });
  const form = h("form", { class: "panel-form runtime-settings-form" });
  const status = h("small", { class: "panel-settings-status", text: t("control.unsavedChanges"), role: "status" });
  const save = h("button", { type: "submit", class: "primary", text: text.save });
  const back = panel.button(t("library"), () => { panel.settingsOpen = false; });
  back.className = "panel-back";
  withIcon(back, "back");
  withIcon(save, "check");
  const cancel = panel.button(t("panel.cancel"), () => {
    panel.runtimeSettingsDraft = null;
    panel.settingsOpen = false;
  });
  /** @type {Map<string, { button: HTMLButtonElement, view: HTMLElement, keys: string[] }>} */
  const pages = new Map();
  /** @param {string} key */
  function select(key) {
    panel.settingsTab = key;
    for (const [id, { button, view }] of pages) {
      view.hidden = id !== key;
      button.setAttribute("aria-pressed", String(!view.hidden));
    }
  }
  const symbols = /** @type {const} */ ({ General: "sliders", Playback: "playback", Storage: "storage", Update: "refresh" });
  /** @param {keyof typeof symbols} key @param {string} heading */
  function group(key, heading) {
    const button = h("button", { type: "button", text: label(key), onclick: () => select(key) });
    const view = h("div", { class: "panel-settings-options" }, [h("h2", { text: label(heading) })]);
    /** @type {string[]} */
    const keys = [];
    pages.set(key, { button, view, keys });
    nav.append(withIcon(button, symbols[key]));
    content.append(view);
    return { view, keys };
  }

  // Drafts contain only the user's changes. Incoming host updates can replace untouched values.
  const lifecycle = ["startAtSignIn", "launchWithCodex", "exitWithCodex", "automaticUpdates", "automaticCompatibilityUpdates"];
  /** @type {Record<string, () => unknown>} */
  const fields = {};
  /** @type {RuntimeSettings} */
  const initial = { ...current, automaticCompatibilityUpdates: current.automaticCompatibilityUpdates !== false };
  /** @param {ReturnType<typeof group>} page @param {string} key @param {string} name */
  function toggle(page, key, name) {
    const input = h("input", { type: "checkbox", class: "panel-switch" });
    const unavailable = key === "startAtSignIn" && !panel.c.summary?.startupSettingsAvailable;
    input.checked = key === "automaticCompatibilityUpdates" ? values[key] !== false : !!values[key];
    input.disabled = !!panel.busy || unavailable;
    input.onchange = change;
    fields[key] = () => input.checked;
    page.keys.push(key);
    const greeting = key === "hideStartGreeting";
    const help = greeting ? appearanceText("hideGreetingHelp") : label(name + "Help");
    page.view.append(row(greeting ? appearanceText("hideGreeting") : label(name), unavailable ? label("Opening") : help, input));
  }
  const general = group("General", "GeneralTitle");
  toggle(general, "startAtSignIn", "Startup");
  toggle(general, "launchWithCodex", "Launch");
  toggle(general, "exitWithCodex", "Exit");
  if (typeof current.hideStartGreeting === "boolean") toggle(general, "hideStartGreeting", "");

  if (Number.isInteger(current.maxConnectedWindows) && Number.isInteger(current.maxPlayingWindows)) {
    const { view, keys } = group("Playback", "WindowsTitle");
    view.append(h("p", { class: "panel-section-help", text: label("WindowsHelp") }));
    /** @param {string} key @param {string} name */
    const limit = (key, name) => {
      const input = h("select");
      for (let count = 1; count <= 10; count++) {
        const option = h("option", { text: label("WindowCount", { count }) });
        option.value = String(count);
        input.append(option);
      }
      input.value = String(values[key]);
      input.disabled = !!panel.busy;
      fields[key] = () => Number(input.value);
      keys.push(key);
      view.append(row(label(name + "Limit"), label(name + "Help"), input));
      return input;
    };
    const connected = limit("maxConnectedWindows", "Connected");
    const playing = limit("maxPlayingWindows", "Playing");
    const clamp = () => {
      if (+playing.value > +connected.value) playing.value = connected.value;
      for (const option of /** @type {HTMLCollectionOf<HTMLOptionElement>} */ (playing.children))
        option.disabled = +option.value > +connected.value;
    };
    clamp();
    connected.onchange = playing.onchange = () => { clamp(); change(); };
  }
  const storage = current.assetStorage;
  if (storage) {
    const { view, keys } = group("Storage", "StorageTitle");
    const path = h("input", { type: "text", "aria-label": label("StorageTitle"), placeholder: storage.defaultPath,
      maxlength: "2048", autocomplete: "off", spellcheck: "false" });
    path.value = values.assetStoragePath ?? storage.defaultPath;
    path.disabled = !!panel.busy;
    path.oninput = change;
    keys.push("assetStoragePath");
    initial.assetStoragePath = current.assetStoragePath === storage.defaultPath ? null : current.assetStoragePath ?? null;
    fields.assetStoragePath = () => path.value.trim() === storage.defaultPath ? null : path.value.trim() || null;
    storageFields(panel, view, path, change);
  }
  const updates = group("Update", "UpdateTitle");
  toggle(updates, "automaticUpdates", "Updates");
  toggle(updates, "automaticCompatibilityUpdates", "CompatibilityUpdates");
  const install = updateFields(panel, updates.view);
  function showStatus() {
    const draft = panel.runtimeSettingsDraft;
    status.hidden = !draft;
    save.disabled = !!panel.busy || !draft;
    if (install) install.disabled = !!panel.busy || !!draft;
    for (const { button, keys } of pages.values())
      button.setAttribute("data-changed", String(!!draft && keys.some(key => key in draft)));
  }
  function change() {
    /** @type {RuntimeSettings} */
    const draft = {};
    for (const [key, read] of Object.entries(fields)) {
      const value = read();
      if (value !== initial[key] && (initial[key] !== undefined || value !== false)) draft[key] = value;
    }
    panel.runtimeSettingsDraft = Object.keys(draft).length ? draft : null;
    showStatus();
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (panel.busy || panel.c.externalApplying) return;
    change();
    const partial = !!panel.c.summary?.runtimeSettingsPatchAvailable;
    const settings = { ...panel.runtimeSettingsDraft };
    if (partial && !panel.runtimeSettingsDraft) return;
    if (!partial) for (const key of lifecycle) settings[key] = fields[key]();
    form.inert = true;
    status.hidden = false;
    status.textContent = label("Saving");
    await panel.action(async () => {
      const saved = await panel.c.request("runtime-settings-write", partial ? { settings, partial } : { settings });
      panel.runtimeSettingsDraft = null;
      panel.runtimeSettings = saved;
      panel.c.receiveRuntimeSettings?.(saved);
      panel.notify(label("Saved"));
    })().finally(() => { form.inert = false; });
  };
  select(panel.settingsTab && pages.has(panel.settingsTab) ? panel.settingsTab : "General");
  showStatus();
  form.append(nav, content, h("div", { class: "panel-form-footer" }, [status, cancel, save]));
  section.append(h("div", { class: "panel-page panel-settings-page" }, [
    h("header", { class: "panel-page-header" }, [h("h1", { text: title }), back]), form,
  ]));
}
