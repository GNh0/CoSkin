import { test, expect } from "claude-code/testing";

test("Register commands without changing the user theme. Apply and clear on explicit requests only.", async ($, on) => {
  const cmds: string[] = [],
    changes: string[] = [];
  on("session.start", () => ({ cwd: "/work" }));
  on("command.register", ($, e) => {
    cmds.push(e.name);
    return { value: undefined };
  });
  on("theme.set", ($, e) => {
    changes.push(e.backdrop?.scene || "missing");
    return { value: { isDrawn: true } };
  });
  on("theme.clear", () => {
    changes.push("clear");
    return { value: { isDrawn: false } };
  });
  await $.session.start({
    surface: "desktop",
    isInteractive: true,
    cwd: "/work",
  });
  expect(cmds).toEqual(["coskin", "coskin-off"]);
  expect(changes).toEqual([]);
  const reply = await $.command.run({ command: "coskin", args: "" });
  expect(changes).toEqual(["coskin"]);
  expect(reply.text).toBe("CoSkin");
  await $.command.run({ command: "coskin-off", args: "" });
  expect(changes).toEqual(["coskin", "clear"]);
});
test("The Desktop Code backdrop mounts as an SVG", async ($, on) => {
  const ui = await $.ui.mount({
    plugin: "coskin",
    surface: "desktop",
    component: "Backdrop",
    requestId: "cs",
    viewport: { columns: 110, rows: 40 },
    props: { plugin: "coskin", scene: "coskin", glass: false },
  });
  expect(await ui.find({ type: "Svg" })).toBeDefined();
  await ui.unmount();
});
