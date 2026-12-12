// @ts-check
import { applicationLocale } from "./locale.js";
import { h } from "./components.js";

const labels = {
  ko: ["복구할 수 있는 편집 초안", "복구", "복구본을 새 테마로 저장"],
  en: ["Recoverable edits", "Restore", "Restore as a new theme"],
  ja: ["復元できる編集下書き", "復元", "新しいテーマとして復元"],
  "zh-CN": ["可恢复的编辑草稿", "恢复", "恢复为新主题"],
};
/** @param {import("./panel.js").Panel} panel */
export function draftRecovery(panel) {
  const drafts = (panel.recoverableDrafts || []).filter((draft) => !draft.active);
  if (!drafts.length) return null;
  const text = labels[applicationLocale(document, navigator)];
  const details = h("details", { class: "panel-card" }, [h("summary", { text: `${text[0]} (${drafts.length})` })]);
  for (const record of drafts)
    details.append(h("div", { class: "row" }, [
      h("span", { text: record.name || record.id }),
      panel.button(panel.c.summary.themes[record.id] ? text[1] : text[2], () => panel.restoreDraft(record)),
    ]));
  return details;
}
