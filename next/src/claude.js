// The theme changes only when the user requests it in this session.
const backdrop = __SVG__;
const scene = "coskin";
export function register(on) {
  on("session.start", async ($, event, next) => {
    await $.command.register({
      name: "coskin",
      description: "Use the CoSkin backdrop in this Code session",
    });
    await $.command.register({
      name: "coskin-off",
      description: "Clear the current session theme",
    });
    return next(event);
  });
  on("command.run", { command: "coskin" }, async ($) => {
    const result = await $.theme.set({
      backdrop: { scene },
      overrideColorScheme: "__MODE__",
    });
    return {
      text: result.isDrawn
        ? "CoSkin"
        : result.reason || "Open a local session in the Desktop Code tab.",
    };
  });
  on("command.run", { command: "coskin-off" }, async ($) => {
    await $.theme.clear();
    return { text: "Session theme cleared." };
  });
  on("ui.render", { component: "Backdrop" }, ($, event, next) => {
    if (event.props.plugin !== $.plugin.name || event.props.scene !== scene)
      return next(event);
    const { Svg } = $.ui.resolve(event);
    return Svg({ source: backdrop, alt: "CoSkin" });
  });
}
