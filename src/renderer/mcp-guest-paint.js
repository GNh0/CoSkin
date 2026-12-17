// @ts-check
import { defaultPaint } from "./profile-selectors.js";
// Built by scripts/bundle.mjs from mcp-guest-program.js.
import guestProgramSource from "../../dist/mcp-guest-program.js";

// Code-owned reading paint; themes cannot supply guest selectors or scripts.
export const MCP_APP_READING_PAINT = Object.freeze({
  rgb: [12, 18, 28],
  opacity: 0.6,
  primary: "#ffffff",
  secondary: "#f8fbff",
  tertiary: "#f2f6fc",
});

// The original app's page-shell markers inside the guest, from the app
// profile. They are passed as data; the guest program itself is fixed.
export const MCP_GUEST_MARKERS = Object.freeze({
  shell: defaultPaint.mcpGuestShell,
  clear: defaultPaint.mcpGuestClear,
  protect: defaultPaint.mcpGuestProtect,
  frame: defaultPaint.mcpGuestFrame,
});

/**
 * @param {string} owner
 * @param {boolean} active
 */
export function mcpGuestPaintProgram(owner, active) {
  const options = JSON.stringify({
    owner,
    active,
    reading: MCP_APP_READING_PAINT,
    markers: MCP_GUEST_MARKERS,
  });
  // The bundle declares its global name with `var`, so the wrapper keeps it
  // local to this call instead of leaving it on the guest's window.
  return `(()=>{${guestProgramSource}\nreturn __coskinMcpGuestProgram.paintNativeMcpGuest(${options})})()`;
}
