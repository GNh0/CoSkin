// Ambient types for the renderer's JS modules (checked with `// @ts-check`
// through tsconfig.renderer.json). Types only: nothing here is bundled.

declare module "*.css" {
  const text: string;
  export default text;
}

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
}

interface Navigator {
  readonly windowControlsOverlay?: WindowControlsOverlay;
}

interface Window {
  /** The live renderer controller (set by entry.js). */
  __coskin?: import("./controller.js").Controller;
  __coskinReady?: Promise<unknown>;
  __coskinReadyState?: "pending" | "fulfilled" | "rejected";
  __coskinValidate?: (...args: any[]) => unknown;
  __coskinValidateCompatibility?: (...args: any[]) => unknown;
  __coskinDirectMediaAvailable?: boolean;
  __coskinDecode?: (
    transfer: { token: string; length: number; chunkBytes: number },
    mime: string,
  ) => Promise<unknown>;
  /** `source` is a host `asset-open` reply for a temporary validation file. */
  __coskinDecodeURL?: (source: import("./media-source.js").AssetSource) => Promise<boolean>;
  // Host-injected values (native bridge).
  __coskinHostVersion?: string;
  __coskinEngineVersion?: string;
  __coskinSessionId?: string;
  __coskinRequestEpoch?: string;
  /** Identifies this document to the host; a reload starts without it. */
  __coskinDocument?: string;
  __coskinCompatibilityHotfix?: import("./app-compatibility.js").CompatibilityHotfix | null;
  __coskinNativeMotionPaused?: boolean;
  __coskinNativeSuspended?: boolean;
  __coskinRequest: (payload: string) => unknown;
  __coskinGuestBridge?: boolean;
  /** Guest-world MCP paint state (mcp-guest-paint.js, inside the MCP sandbox). */
  __coskinMcpGuestPaint?: {
    owner: string;
    lastSeen: number;
    refresh(): void;
    diagnostics(): { paintedDocuments: number; opaqueSurfaces: number };
    dispose(): void;
  };
}

// Built by scripts/bundle.mjs; typecheck may run before the bundle exists.
declare module "*/dist/gif-worker.json" {
  const source: string;
  export default source;
}
declare module "*/dist/mcp-guest-program.js" {
  const source: string;
  export default source;
}
