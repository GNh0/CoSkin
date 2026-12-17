(() => {
  // The revision changes whenever this bridge's behaviour does, so a bridge left
  // in Codex by an older CoSkin build is replaced instead of reused.
  const revision = 3;
  if (globalThis.__coskinRendererBridge?.contractVersion === 2 && globalThis.__coskinRendererBridge.revision === revision)
    return true;
  globalThis.__coskinRendererBridge?.dispose();
  const load = process.getBuiltinModule("module").createRequire(
    process.resourcesPath + "/app.asar/package.json",
  );
  const { webContents, BrowserWindow, app } = load("electron");
  const sessions = new Map();
  // Every debugger attachment gets a new generation. The host compares it on
  // each reply: a changed generation means bindings, Runtime.enable and the
  // isolated world of the previous attachment are gone and must be set up again.
  let attachments = 0;
  const backgroundViews = new Map();
  const page = (id) => {
    const contents = webContents.fromId(id);
    if (!contents || contents.isDestroyed() || contents.getType() !== "window")
      throw Error("The Codex window is unavailable");
    const url = new URL(contents.getURL());
    if (url.protocol !== "app:" || url.host !== "-" || url.hash ||
        !(url.pathname === "/index.html" && !url.search || url.pathname === "/detached-window.html" && url.search === "?initialRoute=%2Fdetached-window"))
      throw Error("The window is outside the Codex interface");
    return contents;
  };
  const restoreBackgroundView = (id) => {
    const state = backgroundViews.get(id);
    if (!state) return 0;
    backgroundViews.delete(id);
    for (const undo of state.undo.reverse()) {
      try { undo(); } catch {}
    }
    for (const [view, record] of state.views) {
      try {
        if (!view.webContents.isDestroyed()) record.setVisible.call(view, record.visible);
      } catch {}
    }
    try {
      if (state.focused && !state.focused.isDestroyed() && state.window.isFocused() &&
          state.contents.isFocused() && [...state.views].some(([view, record]) => view.webContents === state.focused && record.visible))
        state.focused.focus();
    } catch {}
    return state.views.size;
  };
  const setBackgroundView = (id, active) => {
    const contents = page(id);
    if (typeof active !== "boolean") throw Error("Invalid background-only visibility");
    if (!active) return {supported: true, hidden: false, views: restoreBackgroundView(id)};
    const window = BrowserWindow.fromWebContents(contents), root = window?.contentView;
    if (!root) return {supported: false, hidden: false, views: 0};
    let state = backgroundViews.get(id);
    if (!state) {
      state = {contents, window, views: new Map(), parents: new Set(), undo: []};
      backgroundViews.set(id, state);
    }
    const replace = (owner, name, replacement) => {
      const previous = Object.getOwnPropertyDescriptor(owner, name);
      owner[name] = replacement;
      state.undo.push(() => {
        if (owner[name] !== replacement) return;
        if (previous) Object.defineProperty(owner, name, previous);
        else delete owner[name];
      });
    };
    const cover = (view) => {
      // BrowserWindow's own shell stays visible so its background and titlebar
      // remain usable. Only this window's embedded native content is hidden.
      if (view.webContents && view.webContents !== contents && !view.webContents.isDestroyed() &&
          typeof view.setVisible === "function" && typeof view.getVisible === "function") {
        let record = state.views.get(view);
        if (!record) {
          record = {visible: view.getVisible(), setVisible: view.setVisible};
          state.views.set(view, record);
          if (view.webContents.isFocused?.()) state.focused = view.webContents;
          replace(view, "setVisible", function (visible) {
            record.visible = visible;
            return record.setVisible.call(this, false);
          });
        }
        record.setVisible.call(view, false);
      }
      if (!state.parents.has(view) && typeof view.addChildView === "function") {
        state.parents.add(view);
        const add = view.addChildView;
        replace(view, "addChildView", function (child, ...args) {
          const result = add.call(this, child, ...args);
          cover(child);
          return result;
        });
      }
      for (const child of view.children || []) cover(child);
    };
    try {
      cover(root);
      if (state.focused?.isFocused?.()) contents.focus();
      return {supported: true, hidden: true, views: state.views.size};
    } catch (error) {
      restoreBackgroundView(id);
      throw error;
    }
  };
  const commands = new Set([
    "Runtime.enable", "Runtime.addBinding", "Runtime.evaluate", "Runtime.callFunctionOn",
    "Runtime.removeBinding", "Page.bringToFront", "Page.getFrameTree", "Page.createIsolatedWorld",
  ]);
  // Codex pages carry a CSP <meta> whose media-src allows https: but not the
  // loopback media server. Video therefore asks for a reserved .invalid host,
  // and only that host is mapped here onto the loopback URL; the page's policy
  // stays in force for every other request. Without this, every video had to
  // cross the request channel as base64 and sit whole in renderer memory.
  const mediaProxyHost = "https://coskin-media.invalid/media/";
  // Only the window that registered a token may load it through its proxy.
  const proxiedMedia = (url, id) => {
    const token = url.startsWith(mediaProxyHost) ? url.slice(mediaProxyHost.length) : "";
    const endpoint = globalThis.__coskinNativeEndpoint;
    if (!/^[a-f0-9]{64}$/.test(token) || typeof endpoint?.proxyTarget !== "function") return null;
    const target = endpoint.proxyTarget(token, id);
    return typeof target === "string" && /^http:\/\/127\.0\.0\.1:\d{4,5}\/media\/[a-f0-9]{64}$/.test(target) ? target : null;
  };
  // Liveness uses the monotonic clock with the same policy as the pipe
  // session: 90 seconds of silence, checked every 15 seconds. A check that runs
  // far later than scheduled means the machine slept; the host then gets a
  // fresh lease instead of being expired before its first heartbeat.
  const leaseMs = 90000, leaseCheckMs = 15000;
  const monotonic = () => performance.now();
  let heartbeat = monotonic(), lastCheck = heartbeat;
  const lease = setInterval(() => {
    const now = monotonic();
    if (now - lastCheck > leaseCheckMs * 3) heartbeat = now;
    lastCheck = now;
    if (now - heartbeat > leaseMs) globalThis.__coskinRendererBridge?.dispose();
  }, leaseCheckMs);
  lease.unref();
  globalThis.__coskinRendererBridge = {
    contractVersion: 2,
    revision,
    mediaProxyHost,
    /** The current debugger attachment of a window, or null before the first command. */
    attachState(id) {
      const session = sessions.get(id);
      return session ? {generation: session.generation, fetch: session.fetch === true} : null;
    },
    /** Whether the window's media proxy (Fetch interception) is active. */
    proxyReady(id) {
      return sessions.get(id)?.fetch === true;
    },
    metrics() {
      return (app?.getAppMetrics() ?? []).map(({pid, type, cpu, memory}) => ({pid, type, cpu, memory}));
    },
    async capture(id) {
      return (await page(id).capturePage()).toPNG().toString("base64");
    },
    list() {
      heartbeat = monotonic();
      for (const id of backgroundViews.keys()) {
        try { setBackgroundView(id, true); } catch { restoreBackgroundView(id); }
      }
      return webContents.getAllWebContents().filter(contents => {
        try { return page(contents.id) === contents; } catch { return false; }
      }).map(contents => {
        const window = BrowserWindow.fromWebContents(contents);
        return {id: String(contents.id), type: "page", url: contents.getURL(), nativeWindow: window?.getNativeWindowHandle().readBigUInt64LE().toString(16) ?? null};
      });
    },
    async command(id, method, parameters) {
      // Any traffic proves the host is alive; list() alone can stall for a long
      // scan while commands keep flowing, and the lease must not expire then.
      heartbeat = monotonic();
      if (method === "CoSkin.backgroundView") return setBackgroundView(id, parameters?.active);
      if (!commands.has(method)) throw Error("Unsupported CoSkin debugger command");
      const contents = page(id);
      if (method === "Page.bringToFront") {
        const window = BrowserWindow.fromWebContents(contents);
        if (window) { if (window.isMinimized()) window.restore(); window.focus(); }
        return {};
      }
      if (!sessions.has(id)) {
        if (contents.debugger.isAttached())
          throw Error("Another debugger is using the Codex window");
        contents.debugger.attach("1.3");
        const listener = (_, event, data) => {
          if (event === "Runtime.bindingCalled" && data.name === "__coskinRequest")
            globalThis.__coskinRendererEvent?.(JSON.stringify({id, method:event, params:data}));
          else if (event === "Fetch.requestPaused") {
            const target = proxiedMedia(String(data.request?.url ?? ""), id);
            const reply = target
              ? contents.debugger.sendCommand("Fetch.continueRequest", {requestId: data.requestId, url: target})
              : contents.debugger.sendCommand("Fetch.failRequest", {requestId: data.requestId, errorReason: "BlockedByClient"});
            reply.catch(() => {});
          }
        };
        const detached = () => {
          if (sessions.get(id)?.listener === listener) sessions.delete(id);
          contents.debugger.removeListener("message", listener);
        };
        contents.debugger.on("message", listener);
        contents.debugger.once("detach", detached);
        const session = {contents, listener, detached, generation: ++attachments, fetch: false};
        sessions.set(id, session);
        try {
          await contents.debugger.sendCommand("Fetch.enable", {patterns: [{urlPattern: mediaProxyHost + "*", resourceType: "Media", requestStage: "Request"}]});
          session.fetch = true;
        } catch {} // Without the proxy no proxy URL is issued; video uses the transfer path.
      }
      return await contents.debugger.sendCommand(method, parameters);
    },
    detach(id) {
      restoreBackgroundView(id);
      try { globalThis.__coskinNativeEndpoint?.releaseOwner?.(id); } catch {}
      const session = sessions.get(id);
      if (!session) return;
      sessions.delete(id);
      session.contents.debugger.removeListener("message", session.listener);
      session.contents.debugger.removeListener("detach", session.detached);
      if (!session.contents.isDestroyed() && session.contents.debugger.isAttached())
        session.contents.debugger.detach();
    },
    dispose() {
      clearInterval(lease);
      for (const id of backgroundViews.keys()) restoreBackgroundView(id);
      for (const id of Array.from(sessions.keys())) {
        try { this.detach(id); } catch {}
      }
      delete globalThis.__coskinRendererBridge;
    },
  };
  return true;
})()
