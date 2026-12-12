// @ts-check
import { t } from "./messages.js";
import { h, busyImage, icon } from "./components.js";
import { mountPreview } from "./previews.js";
import { themeMetadata } from "./theme-metadata.js";
import { applicationState } from "./revision-status.js";
import { favoriteButton, organizationForm } from "./library-organization.js";
import { typographyControls } from "./typography-controls.js";
import { mediaBadge } from "./theme-media-info.js";
import {
  backgroundExportForm,
  backgroundExportText,
} from "./background-export.js";
import {
  detailNavigationBar,
  detailNavigationPrompt,
} from "./detail-navigation.js";

/** @typedef {import("./panel.js").Panel} Panel */
/**
 * @param {Panel} panel
 * @param {Parameters<typeof icon>[0]} name
 * @param {string} label
 * @param {() => unknown} run
 */
const iconButton = (panel, name, label, run) => {
  const button = panel.button("", run);
  button.className = "icon-button";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(icon(name));
  return button;
};

/**
 * One primary action whose label says what it will do, a status line only
 * when there is something to know, and the rarely used management actions
 * behind a menu instead of a second row of equal-weight buttons.
 */
/** @param {Panel} panel */
function summaryCard(panel) {
  const manifest = panel.doc.manifest;
  const state = applicationState(panel);
  const apply = panel.button(
    t(
      state === "outdated"
        ? "control.detailApplyChanges"
        : state === "applied"
          ? "control.detailReapply"
          : "apply",
    ),
    () => panel.apply(),
  );
  apply.className = state === "applied" ? "secondary" : "primary";
  const status =
    state === "applied"
      ? h("p", { class: "detail-status is-applied", role: "status" }, [
          icon("check"),
          h("span", { text: t("control.detailApplied") }),
        ])
      : state === "outdated"
        ? h("p", {
            class: "detail-status is-outdated",
            role: "status",
            text: t("control.detailOutdated"),
          })
        : state === "unsaved"
          ? h("p", {
              class: "detail-status is-outdated",
              role: "status",
              text: t("control.unsavedChanges"),
            })
          : null;
  const more = /** @type {HTMLDetailsElement} */ (h("details", { class: "detail-more-menu" }));
  more.open = !!panel.detailMoreOpen;
  more.addEventListener("toggle", () => {
    panel.detailMoreOpen = more.open;
  });
  const closeMore = () => {
    more.open = panel.detailMoreOpen = false;
  };
  more.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !more.open) return;
    event.stopPropagation();
    closeMore();
    more.querySelector("summary")?.focus();
  });
  // Clicking or tabbing anywhere else dismisses the menu like a native one.
  more.addEventListener("focusout", (event) => {
    if (!more.contains(/** @type {Node | null} */ (event.relatedTarget))) closeMore();
  });
  /**
   * @param {string} label
   * @param {() => unknown} run
   * @param {boolean} [danger]
   */
  const menuItem = (label, run, danger = false) => {
    const item = panel.button(label, () => {
      panel.detailMoreOpen = false;
      return run();
    });
    item.setAttribute("role", "menuitem");
    if (danger) item.className = "panel-danger-action";
    return item;
  };
  more.append(
    h("summary", { "aria-label": t("control.detailMore"), title: t("control.detailMore") }, [icon("more")]),
    h("div", { class: "detail-more-panel", role: "menu" }, [
      menuItem(t("export"), () => panel.export()),
      ...(panel.c.summary.backgroundExportAvailable
        ? [
            menuItem(backgroundExportText("title"), () => {
              panel.backgroundExportOpen = !panel.backgroundExportOpen;
            }),
          ]
        : []),
      menuItem(t("duplicate"), () => panel.duplicate()),
      menuItem(t("delete"), () => (panel.deleteConfirm = panel.selected), true),
    ]),
  );
  return h("div", { class: "panel-card detail-summary" }, [
    h("div", { class: "detail-title-row" }, [
      h("h1", { text: manifest.name }),
      h("div", { class: "detail-title-actions" }, [
        favoriteButton(panel, /** @type {string} */ (panel.selected), manifest.name),
        iconButton(panel, "pencil", t("control.detailEditInfo"), () => {
          panel.metadataMode = "edit";
          panel.render();
        }),
      ]),
    ]),
    h("p", {
      class: "detail-byline",
      text: t("author", { name: manifest.author.name }),
    }),
    manifest.description
      ? h("p", { class: "detail-description", text: manifest.description })
      : h("p", {
          class: "detail-description is-empty",
          text: t("control.detailNoDescription"),
        }),
    ...(status ? [status] : []),
    h("div", { class: "detail-actions detail-primary-actions" }, [
      apply,
      panel.button(t("preview"), () => panel.startPreview()),
      panel.button(t("edit"), () => panel.enterEdit()),
      more,
    ]),
  ]);
}

/**
 * @param {Panel} panel
 * @param {HTMLElement} section
 */
export function detailPage(panel, section) {
  const page = h("div", { class: "panel-page panel-detail-page" });
  const back = panel.button(t("back"), () => (panel.detail = false));
  back.className = "panel-back";
  page.append(
    h("header", { class: "panel-topbar" }, [
      back,
      detailNavigationBar(panel),
      ...(panel.c.summary.backgroundExportAvailable
        ? [
            iconButton(panel, "download", backgroundExportText("downloads"), () => {
              panel.downloadsOpen = true;
            }),
          ]
        : []),
    ]),
  );
  const navigationPrompt = detailNavigationPrompt(panel);
  if (navigationPrompt) page.append(navigationPrompt);
  const preview = busyImage();
  preview.className = "detail-preview";
  const selected = /** @type {string} */ (panel.selected);
  const badge = mediaBadge(panel, selected, panel.baseRevision, panel.profile);
  mountPreview(panel, preview, selected, panel.baseRevision, 1280, {
    onVisible: () => badge.load(),
  });
  const media = h("div", { class: "panel-card detail-media-card" }, [
    preview,
    h("div", { class: "detail-media-caption" }, [
      h("span", { text: t("preview") }),
      badge.element,
    ]),
  ]);
  const info = h("div", { class: "detail-info" }, [summaryCard(panel)]);
  // Forms opened from the summary appear right under it, where the eye is.
  if (panel.metadataMode === "edit") info.append(themeMetadata(panel));
  if (panel.backgroundExportOpen && panel.c.summary.backgroundExportAvailable)
    info.append(backgroundExportForm(panel));
  info.append(organizationForm(panel), typographyControls(panel));
  page.append(h("div", { class: "detail-layout" }, [media, info]));
  section.append(page);
}
