// @ts-check
import { uploadFile } from "./file-transfer.js";
import { internalClick } from "./trusted-input.js";
import { assetGuidanceUi } from "./media-guidance.js";
import { typographyControls } from "./typography-controls.js";
import { editorChrome, inspectorPreview } from "./editor-chrome.js";
import { t } from "./messages.js";
import { h, icon } from "./components.js";
import { text, layerLabels, targetLabels } from "./strings.js";
import { STATES } from "../core/engine.ts";
import { requireEngineVersion } from "../core/engine-version.ts";
import { MEDIA_LIMITS, isVideoMime } from "../core/media-limits.js";
import { effectEditor } from "./effects-editor.js";
import { effectPresets } from "./effect-presets.js";
import { editorState, defaultEditorLayer } from "./editor-model.js";
import { motionPolicyUi } from "./motion-policy-ui.js";
import { targetScopeUi } from "./target-scope-ui.js";
import { displayConditionUi } from "./display-condition-ui.js";
import { editableState } from "../core/edit-state.ts";
/** @typedef {import("./panel.js").Panel} Panel */
/** @typedef {import("../core/contracts.ts").LayerName} LayerName */
/**
 * @param {Panel} panel
 * @param {HTMLElement} inspectorRoot
 */
export function editorContext(panel, inspectorRoot) {
  editorChrome(panel, inspectorRoot);
  const body = h("div", {
    class: "inspector-body",
    role: "tabpanel",
    id: "coskin-inspector-body",
    "aria-labelledby":
      "coskin-inspector-tab-" +
      (panel.activeSection === "icon"
        ? "image"
        : panel.activeSection || "image"),
  });
  inspectorRoot.append(body);
  const targetScope = targetScopeUi(panel);
  if (targetScope)
    /** @type {Element} */ (inspectorRoot.querySelector(".inspector-header>div")).append(targetScope);
  const conditionNotice = displayConditionUi(panel);
  const differences = conditionNotice
    ? h("details", { class: "inspector-differences" }, [
        h("summary", { text: t("control.imageDifferences") }),
        conditionNotice,
      ])
    : null;
  const selectors = h("div", { class: "inspector-selectors" });
  body.append(selectors);
  const target = /** @type {HTMLSelectElement} */ (h("select", { "aria-label": t("control.target") }));
  const profileRules = () =>
    /** @type {import("../core/contracts.ts").Profile} */ (panel.doc.theme.profiles.find((p) => p.id === panel.profile)).rules;
  const supported = new Set([
    ...(panel.c.adapter.supportedTargets || Object.keys(targetLabels)),
    ...profileRules().map((r) => r.target),
    panel.target,
  ]);
  for (const value of supported)
    target.append(h("option", { value, text: targetLabels[/** @type {string} */ (value)] || value }));
  target.value = /** @type {string} */ (panel.target);
  target.disabled = !!(panel.busy || panel.c.externalApplying);
  target.onchange = () => {
    if (panel.busy || panel.c.externalApplying || target.value === panel.target) return;
    panel.selectTarget(target.value);
    panel.render();
  };
  selectors.append(h("div", { class: "control-field" }, [
    h("label", { text: t("control.target") }), target,
  ]));
  const state = /** @type {HTMLSelectElement} */ (h("select", { "aria-label": t("control.displayCondition") }));
  const labels = [
    t("control.alwaysShow"),
    t("control.selected"),
    t("control.onHover"),
    t("control.selectedHover"),
    t("control.focus"),
    t("control.pressed"),
    t("control.disabled"),
  ];
  STATES.forEach((s, i) =>
    state.append(h("option", { value: s, text: labels[i] })),
  );
  state.value = panel.state || "base";
  state.onchange = () => {
    panel.state = /** @type {import("../core/contracts.ts").StateName} */ (state.value);
    panel.render();
  };
  selectors.append(
    h("div", { class: "control-field" }, [
      h("label", { text: t("control.displayCondition") }),
      state,
    ]),
  );
  if (panel.activeSection !== "animation") {
    const layers = /** @type {HTMLSelectElement} */ (h("select", { "aria-label": t("control.layerChoose") }));
    for (const [value, label] of Object.entries(layerLabels))
      if (panel.activeSection !== "icon" || value === "icon")
        layers.append(h("option", { value, text: label }));
    layers.value =
      panel.selectedLayer ||
      (panel.activeSection === "icon"
        ? "icon"
        : defaultEditorLayer(/** @type {string} */ (panel.target)));
    layers.onchange = () => {
      panel.selectedLayer = /** @type {LayerName} */ (layers.value);
      panel.render();
    };
    selectors.append(
      h("div", { class: "control-field" }, [
        h("label", { text: t("control.layer") }),
        layers,
      ]),
    );
  }
  const rules = panel.targetItem
    ? panel.doc.localOverrides?.[panel.profile] || []
    : profileRules();
  const data = rules.find(
    (r) =>
      r.target === (panel.target || "main.surface") &&
      (!panel.targetItem || r.item === panel.targetItem),
  )?.states[panel.state || "base"];
  for (const [layer, label] of /** @type {[LayerName, string][]} */ (Object.entries(layerLabels))) {
    if (panel.activeSection === "animation") continue;
    const chosen =
      panel.selectedLayer ||
      (panel.activeSection === "icon"
        ? "icon"
        : defaultEditorLayer(/** @type {string} */ (panel.target)));
    if (layer !== chosen) continue;
    /** @type {import("../core/contracts.ts").LayerStyle} */
    const current = editorState(panel).style?.[layer] || {};
    if (layer === "text") {
      const mode = /** @type {HTMLSelectElement} */ (h("select", { "aria-label": t("textColorMode") }));
      for (const [value, label] of [
        ["theme", t("textColorTheme")],
        ["auto", t("autoTextColor")],
        ["manual", t("textColorManual")],
      ])
        mode.append(h("option", { value, text: label }));
      mode.value =
        current.autoColor === true
          ? "auto"
          : current.autoColor === false
            ? "manual"
            : "theme";
      mode.onchange = () => {
        panel.change(() => {
          const s = panel.rule();
          s.style ??= {};
          s.style.text ??= {};
          if (mode.value === "theme") delete s.style.text.autoColor;
          else s.style.text.autoColor = mode.value === "auto";
          requireEngineVersion(panel.doc.manifest, "0.1.2");
        });
        panel.render();
      };
      const color = /** @type {HTMLInputElement} */ (h("input", {
        type: "color",
        value: current.color || "#f0eef8",
        "aria-label": t("textColorManual"),
      }));
      color.disabled =
        mode.value === "auto" ||
        (mode.value === "theme" && !!panel.doc.theme.autoTextColor);
      color.onchange = () => {
        panel.change(() => {
          const s = panel.rule();
          s.style ??= {};
          s.style.text ??= {};
          s.style.text.color = color.value;
          s.style.text.autoColor = false;
          requireEngineVersion(panel.doc.manifest, "0.1.2");
        });
        panel.render();
      };
      body.append(h("label", { text: t("textColorMode") }), mode, color);
      const family = /** @type {HTMLInputElement} */ (h("input", {
        value: current.family || "",
        maxLength: 80,
        "aria-label": t("fontFamily"),
        placeholder: t("textColorTheme"),
      }));
      const weight = /** @type {HTMLInputElement} */ (h("input", {
        type: "number",
        value: current.weight ?? "",
        min: 100,
        max: 900,
        step: 100,
        "aria-label": t("fontWeight"),
        placeholder: "400",
      }));
      family.onchange = () => {
        panel.change(() => {
          const s = panel.rule();
          s.style ??= {};
          s.style.text ??= {};
          if (family.value.trim()) s.style.text.family = family.value.trim();
          else delete s.style.text.family;
          requireEngineVersion(panel.doc.manifest, "0.1.2");
        });
        panel.render();
      };
      weight.onchange = () => {
        panel.change(() => {
          const s = panel.rule();
          s.style ??= {};
          s.style.text ??= {};
          if (weight.value) s.style.text.weight = Number(weight.value);
          else delete s.style.text.weight;
        });
        panel.render();
      };
      body.append(
        h("label", { text: t("fontFamily") }),
        family,
        h("label", { text: t("fontWeight") }),
        weight,
      );
    }
    if (
      panel.activeSection === "opacity" &&
      layer !== "text" &&
      layer !== "decoration" &&
      layer !== "icon"
    ) {
      const color = /** @type {HTMLInputElement} */ (h("input", {
        type: "color",
        value: current.color || "#6d9eff",
        "aria-label": label + t("control.colorSuffix"),
      }));
      color.onchange = () => {
        panel.change(() => {
          const s = panel.rule();
          s.style ??= {};
          /** @type {import("../core/contracts.ts").LayerStyle} */ (s.style[layer] ??= {}).color = color.value;
        });
        panel.render();
      };
      body.append(
        h("div", { class: "color-field" }, [
          h("label", { text: label + t("control.colorSuffix") }),
          color,
          h("output", { text: color.value.toUpperCase() }),
        ]),
      );
    }
    const opacity = /** @type {HTMLInputElement} */ (h("input", {
      type: "range",
      min: "0",
      max: "100",
      step: "5",
      value: Math.round((current.opacity ?? 1) * 100),
      "aria-label": label + t("control.opacitySuffix"),
    }));
    opacity.onchange = () => {
      panel.change(() => {
        const s = panel.rule();
        s.style ??= {};
        /** @type {import("../core/contracts.ts").LayerStyle} */ (s.style[layer] ??= {}).opacity = Number(opacity.value) / 100;
      });
      panel.render();
    };
    const opacityValue = h("output", { text: opacity.value + "%" });
    opacity.oninput = () => (opacityValue.textContent = opacity.value + "%");
    body.append(
      h("div", { class: "slider-heading" }, [
        h("label", { text: t("panel.opacity") }),
        opacityValue,
      ]),
      opacity,
    );
    if (
      panel.activeSection !== "opacity" &&
      ["background", "decoration", "icon"].includes(layer)
    ) {
      const file = /** @type {HTMLInputElement} */ (h("input", {
        type: "file",
        class: "visually-hidden",
        accept: "image/png,image/jpeg,image/gif,video/mp4,video/webm",
        "aria-label": label + t("control.imageSuffix"),
      }));
      file.onchange = panel.action(async () => {
        const image = /** @type {FileList} */ (file.files)[0];
        if (!image) return;
        const destination = {
          document: panel.doc,
          profile: panel.profile,
          target: /** @type {string} */ (panel.target),
          item: panel.targetItem || null,
          state: panel.state || "base",
        };
        const stored = await uploadFile(panel.c, image, "asset-write");
        if (panel.doc !== destination.document) return;
        const path = "assets/" + stored.hash + stored.extension;
        panel.change(() => {
          panel.doc.assets[path] = stored.hash;
          if (isVideoMime(stored.mime))
            requireEngineVersion(
              panel.doc.manifest,
              stored.mime === "video/webm" || image.size > MEDIA_LIMITS.bytes
                ? "0.1.9"
                : "0.1.2",
            );
          const s = editableState(
            panel.doc,
            destination.profile,
            destination.target,
            destination.item,
            destination.state,
          );
          s.style ??= {};
          const style = /** @type {import("../core/contracts.ts").LayerStyle} */ (s.style[layer] ??= {});
          style.image = path;
          style.fit = "contain";
        }, destination);
      });
      if (current.image && panel.doc.assets[current.image])
        body.append(
          inspectorPreview(panel, panel.doc.assets[current.image], {
            fit: current.fit || "contain",
            opacity: current.opacity ?? 1,
          }),
        );
      const choose = panel.button(t("panel.setImage"), () => internalClick(file));
      choose.className = "image-picker";
      choose.prepend(icon("image"));
      body.append(choose, file, assetGuidanceUi(panel, layer));
      const fit = /** @type {HTMLSelectElement} */ (h("select", { "aria-label": t("control.fit") }));
      for (const [value, label] of [
        ["contain", t("control.contain")],
        ["cover", t("control.cover")],
        ["stretch", t("control.stretch")],
        ["tile", t("control.tile")],
      ])
        fit.append(h("option", { value, text: label }));
      fit.value = current.fit || "contain";
      fit.onchange = () => {
        panel.change(() => {
          const state = panel.rule();
          state.style ??= {};
          /** @type {import("../core/contracts.ts").LayerStyle} */ (state.style[layer] ??= {}).fit =
            /** @type {import("../core/contracts.ts").Fit} */ (fit.value);
        });
        panel.render();
      };
      body.append(h("label", { text: t("control.fit") }), fit);
      const playback = /** @type {HTMLSelectElement} */ (h("select", {
        "aria-label": t("control.animatedImage"),
      }));
      playback.append(
        h("option", { value: "play", text: t("control.play") }),
        h("option", { value: "poster", text: t("control.poster") }),
      );
      playback.value = current.imagePlayback || "play";
      playback.onchange = () => {
        panel.change(() => {
          const state = panel.rule();
          state.style ??= {};
          /** @type {import("../core/contracts.ts").LayerStyle} */ (state.style[layer] ??= {}).imagePlayback =
            /** @type {"play" | "poster"} */ (playback.value);
        });
        panel.render();
      };
      body.append(h("label", { text: t("control.animatedImage") }), playback);
      if (/\.(?:mp4|webm)$/i.test(current.image || "")) {
        const rate = /** @type {HTMLInputElement} */ (h("input", {
          type: "number",
          min: "0.1",
          max: "4",
          step: "0.05",
          required: "",
          value: current.videoPlaybackRate ?? 1,
          "aria-label": t("control.videoPlaybackRate"),
        }));
        rate.onchange = () => {
          if (!rate.checkValidity()) {
            rate.reportValidity();
            return;
          }
          panel.change(() => {
            requireEngineVersion(panel.doc.manifest, "0.1.17");
            const state = panel.rule();
            state.style ??= {};
            /** @type {import("../core/contracts.ts").LayerStyle} */ (state.style[layer] ??= {}).videoPlaybackRate = Number(rate.value);
          });
          panel.render();
        };
        body.append(h("label", { text: t("control.videoPlaybackRate") }), rate);
      }
      if (layer === "icon")
        for (const [key, label, maximum, defaultValue] of /** @type {["sizePx" | "paddingPx", string, number, number][]} */ ([
          ["sizePx", t("control.iconSize"), 256, 20],
          ["paddingPx", t("control.iconPadding"), 64, 0],
        ])) {
          const input = /** @type {HTMLInputElement} */ (h("input", {
            type: "number",
            min: "0",
            max: String(maximum),
            value: current[key] ?? defaultValue,
            "aria-label": label,
          }));
          input.onchange = () => {
            panel.change(() => {
              const state = panel.rule();
              state.style ??= {};
              state.style.icon ??= {};
              state.style.icon[key] = Number(input.value);
            });
            panel.render();
          };
          body.append(h("label", { text: label }), input);
        }
    }
    body.append(
      h("div", { class: "row inspector-reset-actions" }, [
        panel.button(t("control.inherit"), () => {
          panel.change(() => delete panel.rule().style?.[layer]);
        }),
        panel.button(t("control.restoreOriginal"), () => {
          panel.change(() => {
            const s = panel.rule();
            s.style ??= {};
            s.style[layer] = null;
          });
        }),
      ]),
    );
  }
  if (panel.activeSection === "animation") {
    body.append(effectPresets(panel));
    const advancedEffects = h("details", { class: "effect-advanced" }, [
      h("summary", { text: t("control.advanced") }),
    ]);
    advancedEffects.append(effectEditor(panel, data));
    body.append(advancedEffects);
  }
  if (differences) body.append(differences);
  const settings = h("details", { class: "inspector-settings" }, [
    h("summary", { text: t("scope") }),
    panel.scope(),
    typographyControls(panel),
    motionPolicyUi(panel),
  ]);
  body.append(settings);
  const undo = panel.button(
    t("control.undo"),
    () => {
      panel.redo.push(panel.doc);
      panel.doc = /** @type {import("../core/contracts.ts").ThemeDocument} */ (panel.history.pop());
      const scope = panel.scopeUndo.get(panel.doc);
      if (scope) Object.assign(panel, scope);
      panel.dirty = true;
      panel.declare();
      panel.preview();
      panel.scheduleDraft();
    },
    !panel.history.length,
  );
  const redo = panel.button(
    t("control.redo"),
    () => {
      panel.history.push(panel.doc);
      panel.doc = /** @type {import("../core/contracts.ts").ThemeDocument} */ (panel.redo.pop());
      const scope = panel.scopeUndo.get(panel.doc);
      if (scope) Object.assign(panel, scope);
      panel.dirty = true;
      panel.declare();
      panel.preview();
      panel.scheduleDraft();
    },
    !panel.redo.length,
  );
  const save = panel.button(text.save, () => panel.save(), !panel.dirty);
  save.className = "secondary";
  const apply = panel.button(text.apply, () => panel.apply());
  apply.className = "primary";
  inspectorRoot.append(
    h("div", { class: "inspector-footer" }, [
      h(
        "div",
        {
          class: "inspector-history",
          role: "group",
          "aria-label": t("control.undo") + " / " + t("control.redo"),
        },
        [undo, redo],
      ),
      h("div", { class: "inspector-commit" }, [
        panel.button(t("panel.cancelPreview"), () => panel.cancel()),
        save,
        apply,
      ]),
    ]),
  );
}
