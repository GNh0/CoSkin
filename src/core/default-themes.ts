import type { ThemeDocument, ThemeState, Rule } from "./contracts.ts";
interface Palette {
  app: string;
  sidebar: string;
  rail: string;
  composer: string;
  selected: string;
  hover: string;
  ink: string;
  border: string;
}
function theme(id: string, name: string, palette: Palette): ThemeDocument {
  const fill = (color: string) => ({ background: { color, opacity: 1 } });
  const text = () => ({ text: { color: palette.ink } });
  const border = (radiusPx: number) => ({ border: { color: palette.border, widthPx: 1, radiusPx } });
  const surface = (id: string, target: string, style: NonNullable<ThemeState["style"]>): Rule =>
    ({ id, target, states: { base: { style } } });
  const rules = [
    surface("app", "app.background", fill(palette.app)),
    surface("main", "main.surface", { ...fill(palette.app), ...text() }),
    surface("sidebar", "sidebar.surface", { ...fill(palette.sidebar), ...text() }),
    surface("rail", "navigation.bar", fill(palette.rail)),
    surface("composer", "composer.surface", { ...fill(palette.composer), ...border(16), ...text() }),
    {
      id: "threads",
      target: "sidebar.thread-row",
      states: {
        base: { style: text() },
        selected: { style: fill(palette.selected) },
        hover: { style: fill(palette.hover) },
        selectedHover: { style: { ...fill(palette.selected), ...border(8) } },
      },
    },
  ];
  return {
    manifest: {
      format: "coskin.theme",
      formatVersion: 1,
      id: "builtin." + id,
      name,
      version: "1.0.0",
      author: { name: "CoSkin" },
      engine: { minVersion: "0.1.0" },
      requirements: {
        required: rules.map((rule) => "target:" + rule.target),
        optional: [],
      },
      entry: "theme.json",
      defaultProfile: "default",
      files: [],
    },
    theme: { profiles: [{ id: "default", name: "Default", rules }] },
    assets: {},
  };
}
export const defaultThemes: ThemeDocument[] = [
  theme("slate", "Slate", {
    app: "#20232c",
    sidebar: "#191c24",
    rail: "#151820",
    composer: "#2b303c",
    selected: "#3a3d55",
    hover: "#2d3241",
    ink: "#e6eaf3",
    border: "#515974",
  }),
  theme("aurora", "Aurora", {
    app: "#102c34",
    sidebar: "#10232a",
    rail: "#0b1d24",
    composer: "#1b3b43",
    selected: "#245862",
    hover: "#1c444e",
    ink: "#def3f2",
    border: "#45787f",
  }),
  theme("paper", "Paper", {
    app: "#f5f2eb",
    sidebar: "#ece8e1",
    rail: "#e5e0d8",
    composer: "#fffdf9",
    selected: "#ded8ef",
    hover: "#e3e0e8",
    ink: "#3d4051",
    border: "#b8adc9",
  }),
];

// Only an exact previous factory document is eligible for an immutable upgrade.
export const previousDefaultThemes: ThemeDocument[] =
  structuredClone(defaultThemes);
for (const document of previousDefaultThemes) {
  const main = document.theme.profiles[0].rules.find(
    (rule) => rule.target === "main.surface",
  );
  if (main?.states.base?.style) delete main.states.base.style.background;
  const thread = document.theme.profiles[0].rules.find(
    (rule) => rule.target === "sidebar.thread-row",
  );
  if (thread?.states.base?.style) delete thread.states.base.style.background;
}
