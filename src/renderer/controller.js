// @ts-check
import { probeDom } from "./dom-probe.js";
import { assetRetryDelay } from "./asset-retry.js";
import {
  pauseMediaForSidebarScroll,
  sidebarForScroll,
} from "./scroll-media-policy.js";
import { applyThemeTypography } from "./theme-typography.js";
import { heartbeatState, discountSuspension, WATCHDOG_INTERVAL_MS } from "./heartbeat-policy.js";
import { BackgroundView, GreetingVisibility } from "./background-view.js";
import {
  mediaMemoryBytes,
  mediaCacheBudget,
  mediaCacheLimits,
} from "../core/media-budget.js";
import { t } from "./messages.js";
import { isMotionPaused } from "../core/motion-policy.ts";
import { validateCustomEffects } from "../core/custom-effects.ts";
import { playbackBudget } from "../core/motion-playback.ts";
import {
  defaultThemes,
  previousDefaultThemes,
} from "../core/default-themes.ts";
import { localizedFailure } from "./error-messages.js";
import { applicationLocale, observeApplicationLocale } from "./locale.js";
import {
  validateTheme,
  validateManifest,
  capabilities,
} from "../core/engine.ts";
import { CodexAdapter } from "./adapter.js";
import { McpAppBackground } from "./mcp-app-background.js";
import { guestBridgeSource } from "./guest-bridge.js";
import { DecorationManager } from "./decoration-manager.js";
import { renderPlan } from "./render-plan.js";
import { MediaRepository } from "./media-repository.js";
import {
  mutationNeedsDiscovery,
  discoveryMutationOptions,
} from "./mutation-impact.js";
import { Panel } from "./panel.js";
import { decodeMedia, disposeMedia } from "./media.js";
import { ResourceQueue } from "./resource-queue.js";

/** @typedef {import("../core/contracts.ts").ThemeDocument} ThemeDocument */
/** @typedef {import("../core/contracts.ts").Profile} ThemeProfile */
/** @typedef {import("../core/contracts.ts").Flags} Flags */
/** @typedef {import("./adapter.js").DiscoveredTarget} DiscoveredTarget */
/** Decorations are built from discovered targets (layers.js sees a narrower view). */
/** @typedef {import("./decoration-manager.js").ManagedDecoration} Decoration */
/** @typedef {import("./media.js").DecodedMedia} DecodedMedia */
/**
 * Library summary from the host (`list`), plus host capability flags and
 * other dynamic host fields.
 * @typedef {import("../core/contracts.ts").LibrarySummary & {
 *   effects?: import("../core/contracts.ts").CustomEffectDefinition[],
 *   motionPolicy?: import("../core/motion-policy.ts").MotionPolicy,
 *   seedVersion?: number,
 *   runtimeSettingsAvailable?: boolean,
 *   [key: string]: any,
 * }} HostSummary
 */
/**
 * @typedef {object} PendingRequest
 * @property {string} op
 * @property {(value: any) => void} resolve
 * @property {(reason?: unknown) => void} reject
 * @property {ReturnType<typeof setTimeout>} timer
 * @property {(state: string) => void} [finishTiming]
 */
/**
 * @typedef {object} RequestTiming
 * @property {string} op
 * @property {number} startedAt
 * @property {boolean} preview
 * @property {string} state
 * @property {number} clock
 * @property {number} [elapsedMs]
 */

const SCROLL_MAX_WAIT_MS = 1000;
/**
 * @param {Parameters<typeof decodeMedia>[0]} data
 * @param {string} mime
 */
export async function decodeImage(data, mime) {
  const media = await decodeMedia(data, mime);
  disposeMedia(media);
  return true;
}
/** @param {ThemeDocument} doc */
export async function validateDocument(doc) {
  const m = validateManifest(doc.manifest);
  validateTheme(
    doc.theme,
    Object.keys(doc.assets || {}),
    false,
    new Set(m.requirements.optional),
  );
  if (doc.localOverrides) {
    for (const [profile, rules] of Object.entries(doc.localOverrides)) {
      if (!doc.theme.profiles.some((p) => p.id === profile))
        throw Error("개별 항목의 프로필 오류");
      validateTheme(
        {
          profiles: [{ id: profile, name: "개별 항목", rules }],
          customEffects: doc.theme.customEffects,
        },
        Object.keys(doc.assets),
        true,
      );
    }
  }
  if (
    m.format !== "coskin.theme" ||
    m.formatVersion !== 1 ||
    m.entry !== "theme.json" ||
    !doc.theme.profiles.some((p) => p.id === m.defaultProfile)
  )
    throw Error("테마 형식 또는 기본 프로필 오류");
  const minimum = m.engine.minVersion.split(".").map(Number);
  const engineVersion =
    typeof window !== "undefined" ? window.__coskinEngineVersion : undefined;
  const current =
    typeof engineVersion === "string" && /^\d+\.\d+\.\d+$/.test(engineVersion)
      ? engineVersion.split(".").map(Number)
      : [0, 1, 9];
  const difference = minimum.findIndex(
    (part, index) => part !== current[index],
  );
  if (difference >= 0 && minimum[difference] > current[difference])
    throw Error("이 테마에 필요한 엔진 버전을 지원하지 않습니다.");
  const used = new Set();
  for (const p of doc.theme.profiles)
    for (const r of p.rules) {
      used.add("target:" + r.target);
      for (const s of Object.values(r.states))
        for (const effects of Object.values(s.motion?.events || {}))
          for (const e of effects)
            used.add("effect:" + e.effect + "@" + e.effectVersion);
    }
  const declared = [...m.requirements.required, ...m.requirements.optional];
  if (
    new Set(declared).size !== declared.length ||
    [...used].some((c) => !declared.includes(c)) ||
    declared.some((c) => !used.has(c))
  )
    throw Error("지원 기능 선언과 사용한 기능이 일치하지 않습니다.");
  const supported = [
    ...capabilities,
    ...(doc.theme.customEffects || []).map(
      (definition) => "effect:" + definition.id + "@" + definition.version,
    ),
  ];
  if (m.requirements.required.some((c) => !supported.includes(c)))
    throw Error("필수 지원 기능을 사용할 수 없습니다.");
  for (const [path, hash] of Object.entries(doc.assets)) {
    if (!/\.(png|jpe?g|gif|mp4|webm)$/.test(path))
      throw Error("PNG·JPEG·GIF 이미지와 MP4·WebM 영상을 지원합니다.");
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("자산 해시 오류");
  }
  return true;
}
export class Controller {
  /** @returns {MediaRepository} */
  get mediaRepository() {
    if (!this.mediaStore) {
      this.mediaLoadMetrics ??= [];
      /** @type {MediaRepository | undefined} */
      this.mediaStore = new MediaRepository({
        request: (/** @type {string} */ op, /** @type {Record<string, any> | undefined} */ data) => this.request(op, data),
        activeMedia: () => new Set([...this.decorations.values()].flatMap((decoration) => [...decoration.players.values()].map((player) => player.media))),
        isPreview: () => !!this.preview,
        onReady: (/** @type {string} */ hash) => this.renderMediaTargets(hash),
        cache: this.assetCache, pending: this.assetPending, queue: this.assetQueue, abort: this.assetAbort, metrics: this.mediaLoadMetrics,
      });
      this.assetQueue = this.mediaStore.assetQueue;
      /** @type {AbortController | undefined} */
      this.assetAbort = this.mediaStore.assetAbort;
    }
    return this.mediaStore;
  }
  /** @returns {DecorationManager} */
  get themeRenderer() {
    return this.decorationManager ??= new DecorationManager({
      decorations: this.decorations,
      asset: (/** @type {string} */ path) => this.asset(path),
      observe: (/** @type {Element} */ element) => { this.viewportObserver?.observe(element); this.resizeObserver?.observe(element); },
      unobserve: (/** @type {Element} */ element) => { this.viewportObserver?.unobserve(element); this.resizeObserver?.unobserve(element); },
    });
  }
  /** @returns {HostSummary} */
  get summary() {
    // The constructor assigns it first, through the setter.
    return /** @type {HostSummary} */ (this._summary);
  }
  /** @param {HostSummary} value */
  set summary(value) {
    validateCustomEffects(value.effects);
    /** @type {HostSummary} */
    this._summary = value;
  }
  /**
   * @param {string | undefined} appVersion
   * @param {import("./app-compatibility.js").CompatibilityHotfix | null} [hotfix]
   */
  constructor(appVersion, hotfix = null) {
    this.adapter = new CodexAdapter(document, appVersion, hotfix);
    /** @type {Map<Element, Decoration>} */
    this.decorations = new Map();
    /** @type {Map<string, PendingRequest>} */
    this.pending = new Map();
    this.next = 0;
    this.requestEpoch = window.__coskinRequestEpoch || crypto.randomUUID().replaceAll("-", "");
    this.lastHeartbeat = performance.now();
    this.summary = { enabled: false, bindings: {}, documents: {}, themes: {} };
    /** @type {{ document: ThemeDocument, profile: string } | null} */
    this.preview = null;
    /** @type {Map<string, DecodedMedia>} decoded media, and posters under "poster:<hash>" */
    this.assetCache = new Map();
    /** @type {Map<string, Promise<DecodedMedia>>} */
    this.assetPending = new Map();
    this.assetQueue = new ResourceQueue(2);
    /** @type {AbortController | undefined} */
    this.assetAbort = new AbortController();
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)");
    this.nativeMotionPaused = window.__coskinNativeMotionPaused === true;
    this.nativeSuspended = window.__coskinNativeSuspended === true;
    this.suspended = this.nativeSuspended || document.hidden;
    // Declared for the checker only (no runtime effect): fields set lazily
    // here or by panel/background modules.
    /** @type {Panel} set by start() before any caller uses it */
    this.panel;
    /** @type {DiscoveredTarget[] | undefined} */
    this.targets;
    /** @type {import("./media-repository.js").MediaLoadMetric[] | undefined} */
    this.mediaLoadMetrics;
    /** @type {DecorationManager | undefined} */
    this.decorationManager;
    /** @type {Record<string, unknown>[] | undefined} */
    this.renderTimings;
    /** @type {RequestTiming[] | undefined} */
    this.requestTimings;
    /** @type {{ action: string, totalMs: number } | undefined} */
    this.lastPreviewAction;
    /** @type {Map<string, { attempts: number, retryAt: number }> | undefined} */
    this.assetFailures;
    /** @type {Set<Node> | undefined} */
    this.affectedNodes;
    /** @type {WeakMap<Element, string> | undefined} */
    this.interactionStates;
    /** @type {{ dispose(): void } | undefined} set by theme-media-info.js */
    this.backgroundInfo;
    /** @type {{ element: Element, flags: Flags } | null | undefined} */
    this.replay;
  }
  /** @param {import("./app-compatibility.js").CompatibilityHotfix | null} hotfix */
  receiveCompatibility(hotfix) {
    // The acknowledgement names the policy and the document that received it;
    // the host records a delivery only for a matching applied reply.
    const ack = { policy: hotfix?.id ?? null, document: globalThis.window?.__coskinDocument ?? null };
    if (this.disposed) return { applied: false, reason: "disposed", ...ack };
    if (this.connectionProtected()) return { applied: false, reason: "busy", ...ack };
    const previous = this.adapter.compatibility.hotfix;
    /** @param {import("./app-compatibility.js").CompatibilityHotfix | null} value */
    const apply = (value) => {
      this.adapter.compatibility.update(value);
      this.adapter.paintDiscovery.invalidate();
      this.observeNativeSurfaces();
      this.render();
    };
    try {
      apply(hotfix);
      return { applied: true, ...this.compatibilityDiagnostics(), ...ack };
    } catch {
      try {
        apply(/** @type {import("./app-compatibility.js").CompatibilityHotfix | null} */ (previous));
      } catch {
        /* Host rollback retries the last known policy. */
      }
      return { applied: false, reason: "render", ...ack };
    }
  }
  /** @param {unknown} id */
  receiveMediaBackend(id) {
    if (this.disposed || typeof id !== "string") return false;
    const repository = this.mediaRepository;
    // The host sends the backend again after the window's debugger was attached
    // anew; its media proxy may work again, so the proxy is tried once more.
    repository.proxyUnavailable = false;
    if (repository.backendId != null && repository.backendId !== id)
      for (const [element, decoration] of this.decorations)
        if ([...decoration.players.values()].some((player) => !!player.media.releaseSource)) this.themeRenderer.remove(element);
    const changed = repository.resetBackend(id);
    this.assetQueue = repository.assetQueue;
    this.assetAbort = repository.assetAbort;
    if (changed) this.render();
    return changed;
  }
  observeNativeSurfaces() {
    this.observer?.observe(
      document.body,
      discoveryMutationOptions(this.adapter.compatibility.profile),
    );
  }
  domProbe() {
    return probeDom(document, this.adapter);
  }
  // Which profile target/anchor resolved, by which strategy (see locator.js).
  /** Page-world helper source for webview scripting while CoSkin runs isolated. */
  guestBridgeSource() {
    return guestBridgeSource();
  }
  locatorHealth() {
    return this.adapter.locatorHealth?.() ?? null;
  }
  compatibilityDiagnostics() {
    return {
      policy: this.adapter.compatibility.diagnostics(),
      discovery: this.adapter.paintDiscovery.lastStats || null,
      locator: this.locatorHealth(),
      recentRenders: (this.renderTimings || [])
        .slice(-8)
        .map((row) => ({ ...row })),
    };
  }
  /**
   * @param {string} op
   * @param {Record<string, any>} [data]
   * @returns {Promise<any>} the host's JSON reply
   */
  request(op, data = {}) {
    const cleanup =
      [
        "transfer-cancel",
        "transfer-cancel-owner",
        "asset-media-release",
      ].includes(op) ||
      (op === "background-view" && data.active === false);
    if (this.disposed && !cleanup)
      return Promise.reject(Error("연결이 종료되었습니다."));
    this.requestEpoch ??= crypto.randomUUID().replaceAll("-", "");
    const id = this.requestEpoch + ":" + ++this.next;
    const send = () =>
      window.__coskinRequest(
        JSON.stringify({
          ...data,
          contractVersion: 1,
          sessionId: this.sessionId,
          requestId: id,
          op,
        }),
      );
    if (this.disposed) {
      try {
        send();
        return Promise.resolve({ ok: true });
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return new Promise((resolve, reject) => {
      /** @type {RequestTiming} */
      const timing = {
        op,
        startedAt: Date.now(),
        preview: !!this.preview,
        state: "pending",
        clock: performance.now(),
      };
      this.requestTimings ??= [];
      this.requestTimings.push(timing);
      if (this.requestTimings.length > 40) this.requestTimings.shift();
      /** @param {string} state */
      const finishTiming = (state) => {
        timing.state = state;
        timing.elapsedMs = Math.round(performance.now() - timing.clock);
      };
      const timer = setTimeout(
        () => {
          finishTiming("timeout");
          this.pending.delete(id);
          reject(Error("연결 요청 시간이 초과되었습니다."));
          if (this.decorationRefreshPending) this.schedule();
        },
        [
          "runtime-settings-write",
          "asset-storage-pick",
          "background-export-start",
          "background-export-converter-pick",
          "theme-export-save",
        ].includes(op)
          ? 15 * 60 * 1000
          : [
                "asset-write",
                "import",
                "apply",
                "enable",
                "inherit",
                "export",
                "save",
                "create",
              ].includes(op)
            ? 15 * 60 * 1000
            : 30000,
      );
      this.pending.set(id, { op, resolve, reject, timer, finishTiming });
      try {
        send();
      } catch (error) {
        finishTiming("send-failed");
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
        if (this.decorationRefreshPending) this.schedule();
      }
    });
  }
  /**
   * @param {string} id
   * @param {unknown} value
   * @param {any} [error] host failure: a message or a localizable `{ code }`
   */
  response(id, value, error) {
    const p = this.pending.get(id);
    if (!p) return;
    p.finishTiming?.(error ? "failed" : "ready");
    clearTimeout(p.timer);
    this.pending.delete(id);
    if (error)
      p.reject(
        Object.assign(
          Error(typeof error === "string" ? error : localizedFailure(error)),
          { code: error.code || "unknown" },
        ),
      );
    else p.resolve(value);
    if (this.decorationRefreshPending) this.schedule();
  }
  /**
   * One request through the binding and its reply: proves that the host hears
   * this renderer and can answer it. The host asks after every (re)setup.
   * @returns {Promise<boolean>}
   */
  async confirmHost() {
    if (this.disposed) return false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    try {
      const reply = await Promise.race([
        this.request("ping"),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("연결 확인 시간이 초과되었습니다.")), 2500);
        }),
      ]);
      return reply?.ok === true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  /** Whether this window has the shell the library page attaches to. The host
   * asks this instead of keeping its own copy of Codex's DOM markers. */
  canHostLibrary() {
    return !!this.adapter.pageAnchor();
  }
  heartbeat() {
    this.lastHeartbeat = performance.now();
    if (this.hostSilent) {
      this.hostSilent = false;
      this.pauseMotion(!!this.motionBeforeSilence);
    }
    // A hidden window re-syncs its guests when it becomes visible again.
    if (this.suspended) return;
    return this.mcpAppBackground?.heartbeat();
  }
  /** @param {string | undefined} sessionId */
  async start(sessionId) {
    this.sessionId = sessionId;
    this.panel = new Panel(this);
    const syncLocale = () =>
      this.summary.runtimeSettingsAvailable &&
      this.request("runtime-locale", {
        locale: applicationLocale(document, navigator),
      }).catch(() => {});
    this.localeObserver = observeApplicationLocale(document, navigator, () => {
      this.panel.render();
      syncLocale();
    });
    this.summary = await this.request("list");
    await syncLocale();
    if (this.summary.seedVersion !== 3)
      this.summary = await this.request("seed", {
        documents: defaultThemes,
        legacyDocuments: previousDefaultThemes,
      });
    this.panel.render();
    this.events = new AbortController();
    this.greetingVisibility = new GreetingVisibility();
    this.backgroundView = new BackgroundView(this);
    this.mcpAppBackground = new McpAppBackground(document);
    if (this.summary.runtimeSettingsAvailable)
      this.receiveRuntimeSettings(await this.request("runtime-settings-read"));
    const signal = this.events.signal;
    this.reduced.addEventListener(
      "change",
      () => {
        if (this.motionBlocked) this.stopReplay(false);
        for (const d of this.decorations.values()) {
          d.cancel();
          d.serialized = null;
        }
        this.render(this.targets, true);
        if (!this.panel.host.hidden) this.panel.render();
      },
      { signal },
    );
    for (const name of [
      "pointerover",
      "pointerout",
      "focusin",
      "focusout",
      "pointerdown",
      "pointerup",
    ])
      document.addEventListener(
        name,
        (event) => {
          if (name === "pointerover") this.adapter.pointer(event.target);
          this.renderAffected(event.target);
        },
        {
          signal,
          passive: true,
        },
      );
    document.addEventListener(
      "click",
      (e) => {
        for (const [el, dec] of this.decorations)
          if (el.contains(/** @type {Node | null} */ (e.target)))
            dec.play(
              dec.final?.motion,
              dec.final?.motion?.trigger === "click" ? "enter" : "click",
              this.motionBlocked,
            );
      },
      { signal, passive: true },
    );
    window.addEventListener("resize", () => this.schedule(), { signal });
    document.addEventListener(
      "wheel",
      (event) => {
        if (!/** @type {Element} */ (event.target).closest?.("[data-coskin-ui]")) this.onScroll(event);
      },
      { signal, capture: true, passive: true },
    );
    document.addEventListener("scroll", (event) => this.onScroll(event), {
      signal,
      capture: true,
      passive: true,
    });
    document.addEventListener(
      "visibilitychange",
      () => this.refreshVisibility(),
      {
        signal,
      },
    );
    this.observer = new MutationObserver((records) => {
      if (mutationNeedsDiscovery(records, this.adapter.compatibility.profile)) {
        this.adapter.paintDiscovery.invalidate();
        this.schedule();
      }
    });
    this.observeNativeSurfaces();
    this.lastWatchdogTick = performance.now();
    this.timer = setInterval(() => {
      // Monotonic clock: a wall-clock jump is not a lost host. The monotonic
      // clock still runs through system sleep, so the time the page was frozen
      // is taken out of the silence before judging it.
      const now = performance.now();
      this.lastHeartbeat = discountSuspension(this.lastHeartbeat, /** @type {number} */ (this.lastWatchdogTick), now);
      this.lastWatchdogTick = now;
      const state = heartbeatState(now, this.lastHeartbeat);
      if (state === "lost") this.dispose();
      else if (state === "silent" && !this.hostSilent) {
        this.hostSilent = true;
        this.motionBeforeSilence = !!this.nativeMotionPaused;
        this.pauseMotion(true);
      }
    }, WATCHDOG_INTERVAL_MS);
    this.viewportObserver = new IntersectionObserver((entries) => {
      /** @type {Decoration[]} */
      const shown = [];
      for (const entry of entries) {
        const decoration = this.decorations.get(entry.target);
        if (!decoration || decoration.hidden === !entry.isIntersecting)
          continue;
        decoration.hidden = !entry.isIntersecting;
        decoration.setPlaying(decoration.playRequested);
        if (!entry.isIntersecting) decoration.cancel();
        else shown.push(decoration);
      }
      if (!shown.length) return;
      // Rows scrolled into view arrive together; one pass measures and paints
      // them all instead of alternating layout reads and writes per row.
      this.render(
        shown.map((decoration) => /** @type {DiscoveredTarget} */ (decoration.target)),
        true,
      );
      for (const decoration of shown)
        if (!this.scrolling && decoration.activeMotion?.events?.idle?.length)
          decoration.play(decoration.activeMotion, "idle", this.motionBlocked);
    });
    this.resizeObserver = new ResizeObserver((entries) => {
      this.adapter.paintDiscovery.invalidate();
      const finish = this.adapter.paintDiscovery.beginPass();
      let mainSurfaceResized = false;
      try {
        for (const entry of entries) {
          const decoration = this.decorations.get(entry.target);
          if (decoration?.target.target === "main.surface")
            mainSurfaceResized = true;
          decoration?.position();
        }
      } finally {
        finish();
      }
      // Codex keeps inactive tab mains mounted at 0×0. A tab switch can
      // change only geometry, so ordinary mutation discovery will not run.
      if (mainSurfaceResized) this.schedule();
    });
    this.render();
    return this.status();
  }
  schedule() {
    if (this.suspended) {
      this.needsRender = true;
      return;
    }
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      if (!this.disposed) this.render();
    });
  }
  /** @param {DiscoveredTarget} target */
  profiles(target) {
    if (this.preview)
      return [this.ownedProfile(this.preview.document, this.preview.profile)];
    const context = target.target.startsWith("sidebar.")
      ? target.context
      : this.renderContext || this.adapter.context();
    /** @type {(ThemeProfile | undefined)[]} */
    const profiles = [];
    for (const scope of /** @type {string[]} */ ([
      "global",
      context.project && "project:" + context.project,
      context.thread && "thread:" + context.thread,
    ].filter(Boolean))) {
      const binding = this.summary.bindings[scope],
        doc = this.summary.documents[scope];
      if (binding && doc)
        profiles.push(this.ownedProfile(doc, binding.profile));
    }
    return profiles;
  }
  /**
   * @param {ThemeDocument} doc
   * @param {string} id
   * @returns {(ThemeProfile & { autoTextColor?: boolean, fontFamily?: string }) | undefined}
   */
  ownedProfile(doc, id) {
    let cache = this.renderProfileCache?.get(doc);
    if (cache?.has(id)) return cache.get(id);
    const p = doc.theme.profiles.find((p) => p.id === id);
    if (!p) return undefined;
    const result = /** @type {ThemeProfile & { autoTextColor?: boolean, fontFamily?: string }} */ (
      structuredClone(p)
    );
    result.autoTextColor = !!doc.theme.autoTextColor;
    result.fontFamily = doc.theme.fontFamily;
    result.rules.push(...structuredClone(doc.localOverrides?.[id] || []));
    result.rules = result.rules.filter((rule) =>
      this.adapter.supportedTargets.includes(rule.target),
    );
    for (const rule of result.rules)
      for (const state of Object.values(rule.states))
        if (state.motion?.events)
          for (const event of /** @type {import("../core/contracts.ts").EventName[]} */ (
            Object.keys(state.motion.events)
          ))
            state.motion.events[event] = /** @type {import("../core/contracts.ts").Effect[]} */ (
              state.motion.events[event]
            ).filter(
              (effect) =>
                doc.theme.customEffects?.some(
                  (definition) =>
                    definition.id === effect.effect &&
                    definition.version === effect.effectVersion,
                ) ||
                capabilities.includes(
                  "effect:" + effect.effect + "@" + effect.effectVersion,
                ),
            );
    for (const rule of result.rules)
      for (const state of Object.values(rule.states))
        for (const list of Object.values(state.motion?.events || {}))
          for (const effect of list) {
            const definition = doc.theme.customEffects?.find(
              (definition) => definition.id === effect.effect,
            );
            if (definition)
              /** @type {import("../core/custom-effects.ts").RuntimeEffect} */ (effect).customDefinition = definition;
          }
    for (const rule of result.rules)
      for (const state of Object.values(rule.states))
        for (const layer of Object.values(state.style || {}))
          if (layer?.image) layer.image = "sha256:" + doc.assets[layer.image];
    if (this.renderProfileCache) {
      if (!cache) {
        cache = new Map();
        this.renderProfileCache.set(doc, cache);
      }
      cache.set(id, result);
    }
    return result;
  }
  /** @param {Parameters<typeof mediaMemoryBytes>[0]} media */
  mediaBytes(media) { return mediaMemoryBytes(media); }
  /** @param {string} hash @param {Parameters<MediaRepository["storeMedia"]>[1]} media */
  storeMedia(hash, media) { return this.mediaRepository.storeMedia(hash, media); }
  /** @param {string} hash */
  loadMedia(hash) { return this.mediaRepository.loadMedia(hash); }
  previewDiagnostics() {
    return {
      previewing: !!this.preview,
      pendingMedia: this.assetPending.size,
      pendingRequests: this.pending.size,
      cachedMedia: this.assetCache.size,
      recentLoads: (this.mediaLoadMetrics || []).map((row) => ({ ...row })),
      recentRequests: (this.requestTimings || []).map(({ clock, ...row }) => ({
        ...row,
        elapsedMs: row.elapsedMs ?? Math.round(performance.now() - clock),
      })),
      recentRenders: (this.renderTimings || []).map((row) => ({ ...row })),
      lastPreviewAction: this.lastPreviewAction
        ? { ...this.lastPreviewAction }
        : null,
      lastBackgroundToggle: this.backgroundView?.lastToggle
        ? { ...this.backgroundView.lastToggle }
        : null,
      backgroundView: this.backgroundView?.diagnostics() ?? null,
      mcpAppBackground: this.mcpAppBackground?.diagnostics() ?? null,
      nativePaintSurfaces: [...this.decorations.values()]
        .filter((decoration) =>
          ["app.background", "main.surface"].includes(decoration.target.target),
        )
        .map((decoration) => ({
          target: decoration.target.target,
          paintedSources: decoration.paintSurfaces.length,
          unpaintedSources: decoration.paintSurfaces.filter(
            (source) =>
              !source.chromeHeader &&
              !source.summaryHeader &&
              !source.panelBackdrop &&
              /** @type {HTMLElement} */ (source.element).style.getPropertyValue("background-color") !==
                "transparent",
          ).length,
        })),
    };
  }
  /** @param {string} hash */
  renderMediaTargets(hash) {
    /** @type {DiscoveredTarget[]} */
    const targets = [];
    for (const decoration of this.decorations.values())
      if (decoration.serialized?.includes("sha256:" + hash)) {
        decoration.serialized = null;
        targets.push(/** @type {DiscoveredTarget} */ (decoration.target));
      }
    if (targets.length) this.render(targets, true);
    const key = "poster:" + hash;
    const poster = this.assetCache.get(key);
    if (poster && this.assetCache.has(hash)) {
      const active = [...this.decorations.values()].some((decoration) =>
        [...decoration.players.values()].some(
          (player) => player.media === poster,
        ),
      );
      if (!active) {
        this.assetCache.delete(key);
        disposeMedia(poster);
      }
    }
  }
  /** @param {string} path */
  asset(path) {
    const hash = path.startsWith("sha256:") ? path.slice(7) : null;
    if (!hash) return "";
    const cached = this.mediaRepository.get(hash);
    if (cached) {
      this.assetCache.delete(hash);
      this.assetCache.set(hash, cached);
      return cached;
    }
    // A failed load is not retried on every render (pointer/focus/mutation)
    // until its backoff passes, and its error is announced once per backoff.
    const failure = this.assetFailures?.get(hash);
    if (!this.assetPending.has(hash) && !(failure && failure.retryAt > performance.now()))
      this.loadMedia(hash)
        .then(() => {
          this.assetFailures?.delete(hash);
          this.renderMediaTargets(hash);
        })
        .catch((error) => {
          if (this.disposed || error?.name === "AbortError") return;
          this.assetFailures ??= new Map();
          const attempts = (this.assetFailures.get(hash)?.attempts || 0) + 1;
          this.assetFailures.set(hash, {
            attempts,
            retryAt: performance.now() + assetRetryDelay(attempts),
          });
          if (attempts === 1 || attempts % 4 === 0) this.panel.notify(error.message);
        });
    return this.assetCache.get("poster:" + hash) || "";
  }
  /**
   * Pointer and focus events arrive several times per element crossed. Queue
   * them, and in the next frame repaint only targets whose interaction state
   * actually changed: hovering a row no longer repaints #root, the sidebar
   * and main surface on every boundary crossing.
   */
  /** @param {EventTarget | null} node */
  renderAffected(node) {
    if (this.suspended || !this.targets || !(node instanceof Node)) return;
    (this.affectedNodes ??= new Set()).add(node);
    if (this.affectedFrame) return;
    this.affectedFrame = requestAnimationFrame(() => {
      this.affectedFrame = 0;
      const affected = /** @type {Set<Node>} */ (this.affectedNodes);
      const nodes = [...affected];
      affected.clear();
      if (this.disposed || this.suspended || !this.targets) return;
      const changed = this.targets.filter((target) =>
        nodes.some((node) => target.el === node || target.el.contains(node)) &&
        this.interactionChanged(target.el),
      );
      if (changed.length) this.render(changed, true);
    });
  }
  /** @param {Element} element */
  interactionChanged(element) {
    const flags = this.adapter.state(element);
    const key = `${+flags.selected}${+flags.hover}${+flags.focusVisible}${+flags.pressed}${+flags.disabled}`;
    this.interactionStates ??= new WeakMap();
    if (this.interactionStates.get(element) === key) return false;
    this.interactionStates.set(element, key);
    return true;
  }
  get motionBlocked() {
    return isMotionPaused(
      this.summary.motionPolicy,
      this.reduced?.matches || false,
      !!this.nativeMotionPaused,
    );
  }
  /** @param {boolean} value */
  pauseMotion(value) {
    if (this.nativeMotionPaused === value) return;
    this.nativeMotionPaused = value;
    if (value) this.stopReplay(false);
    for (const dec of this.decorations.values())
      if (value) {
        if (dec.closing) {
          dec.dispose();
          this.removeDecoration(dec.target.el);
          continue;
        }
        dec.cancel();
        dec.setPlaying(false);
      }
    this.render();
  }
  /** @param {boolean} value */
  suspend(value) {
    this.nativeSuspended = value;
    this.refreshVisibility();
  }
  refreshVisibility() {
    const value = !!this.nativeSuspended || document.hidden;
    if (this.suspended === value) return;
    this.suspended = value;
    if (value) this.stopReplay(false);
    if (value) {
      for (const d of this.decorations.values()) {
        if (d.closing) {
          d.dispose();
          this.removeDecoration(d.target.el);
          continue;
        }
        d.setSuspended(true);
        d.cancel();
        d.serialized = null;
      }
    } else {
      for (const d of this.decorations.values()) d.setSuspended(false);
      this.needsRender = false;
      this.render();
      // Guests were not kept alive while hidden; renew them now.
      Promise.resolve(this.mcpAppBackground?.heartbeat()).catch(() => {});
    }
  }
  /** @param {HostSummary} summary */
  receiveSummary(summary) {
    this.summary = summary;
    this.render();
    if (!this.panel.host.hidden) this.panel.render();
    return this.status();
  }
  refreshDecorations() {
    if (this.disposed) return false;
    this.decorationRefreshPending = true;
    if (!this.connectionProtected()) this.render();
    return true;
  }
  beginExternalUpdate(allowUpdateRequest = false) {
    if (
      this.externalApplying ||
      this.panel.dirty ||
      this.panel.editing ||
      (this.panel.busy &&
        !(allowUpdateRequest && this.panel.updateRequesting)) ||
      (allowUpdateRequest && this.panel.runtimeSettingsDraft) ||
      this.panel.session.previewing
    )
      return false;
    this.externalApplying = true;
    return true;
  }
  endExternalUpdate() {
    this.externalApplying = false;
    if (this.decorationRefreshPending) this.schedule();
  }
  connectionProtected() {
    return !!(
      this.externalApplying ||
      this.preview ||
      this.pending.size ||
      this.panel?.dirty ||
      this.panel?.editing ||
      this.panel?.busy ||
      this.panel?.session?.previewing ||
      this.panel?.runtimeSettingsDraft
    );
  }
  tryReleaseConnection() {
    if (this.connectionProtected()) return false;
    this.dispose();
    return true;
  }
  trayBusyMessage() {
    return t("control.runtimeTrayBusy");
  }
  /** @param {import("./runtime-settings.js").RuntimeSettings} settings */
  receiveRuntimeSettings(settings) {
    this.panel.runtimeSettings = { ...this.panel.runtimeSettings, ...settings };
    this.greetingVisibility?.refresh(
      this.panel.runtimeSettings.hideStartGreeting !== false,
    );
    if (this.panel.settingsOpen) this.panel.render();
  }
  openLibrary() {
    this.backgroundView?.toggle(false);
    if (!this.adapter.pageAnchor()) return false;
    if (this.panel.editing || this.panel.dirty || this.panel.session.previewing)
      return false;
    this.panel.settingsOpen = false;
    this.panel.openPage();
    return true;
  }
  async persistDraftForExit() {
    if (this.panel.dirty && this.panel.doc) this.panel.scheduleDraft();
    // Exit waits on this answer: true only once the edits are stored as a
    // recoverable draft. On false the host keeps running unless the user
    // explicitly chooses to discard them.
    const stored = await this.panel.stopDraft();
    if (!stored) this.panel.notify(t("control.exitDraftUnsaved"));
    return stored;
  }
  async openSettings() {
    this.backgroundView?.toggle(false);
    if (!this.adapter.pageAnchor()) return false;
    if (this.panel.editing || this.panel.dirty || this.panel.session.previewing)
      return false;
    this.panel.runtimeSettings = await this.request("runtime-settings-read");
    this.panel.runtimeSettingsDraft = null;
    this.panel.settingsOpen = true;
    this.panel.openPage();
    return true;
  }
  /** @param {HostSummary} summary */
  async prepare(summary) {
    const verifiedHashes = new Set();
    const verifiedMedia = new Set();
    let decodedBytes = 0;
    for (const doc of Object.values(summary.documents)) {
      await validateDocument(doc);
      for (const capability of doc.manifest.requirements.required)
        if (
          capability.startsWith("target:") &&
          !this.adapter.supportedTargets.includes(capability.slice(7))
        )
          throw Error("지원하지 않는 꾸미기 대상이 필요합니다.");
      for (const hash of Object.values(doc.assets)) {
        if (verifiedHashes.has(hash)) continue;
        verifiedHashes.add(hash);
        const media = await this.loadMedia(hash);
        verifiedMedia.add(media);
        decodedBytes += this.mediaBytes(media);
        if (decodedBytes > mediaCacheLimits.largeVideo)
          throw Error(
            "테마 전체 이미지의 메모리 예산을 초과했습니다. 이미지 크기나 프레임 수를 줄여 주세요.",
          );
      }
    }
    // Determine the same budget as the runtime cache after inspecting all
    // assets, so a UHD video appearing later cannot make asset order matter.
    if (decodedBytes > mediaCacheBudget(null, verifiedMedia))
      throw Error(
        "테마 전체 이미지의 메모리 예산을 초과했습니다. 이미지 크기나 프레임 수를 줄여 주세요.",
      );
    return true;
  }
  releaseUnusedMedia() { this.mediaRepository.releaseUnusedMedia(); }
  /**
   * @param {DiscoveredTarget[] | null} [subset]
   * @param {boolean} [partial]
   */
  render(subset = null, partial = false) {
    const finish = this.adapter.paintDiscovery?.beginPass();
    try {
      return this.renderPass(subset, partial);
    } finally {
      finish?.();
    }
  }
  /**
   * @param {DiscoveredTarget[] | null} [subset]
   * @param {boolean} [partial]
   */
  renderPass(subset = null, partial = false) {
    if (this.scrolling && !this.scrollMaxWaitDue) {
      this.scrollRenderPending = true;
      return;
    }
    this.scrollMaxWaitDue = false;
    if (this.disposed) return;
    if (this.suspended) {
      this.needsRender = true;
      return;
    }
    const renderStarted = performance.now();
    if (this.decorationRefreshPending && !this.connectionProtected()) {
      this.decorationRefreshPending = false;
      this.stopReplay(false);
      for (const [element, decoration] of [...this.decorations]) {
        decoration.dispose();
        this.removeDecoration(element);
      }
      subset = null;
      partial = false;
    }
    this.renderProfileCache = new WeakMap();
    this.renderContext = this.adapter.context();
    const targets = subset || this.adapter.discover();
    const discoveryMs = Math.round(performance.now() - renderStarted);
    if (!partial) this.targets = targets;
    /** @type {ReturnType<typeof renderPlan<DiscoveredTarget>>[]} */
    const plans = [];
    if (this.summary.enabled || this.preview) {
      for (const target of targets) {
        const profiles = this.profiles(target);
        const replay = this.replay?.element === target.el;
        const flags = replay
          ? /** @type {{ flags: Flags }} */ (this.replay).flags
          : this.adapter.state(target.el);
        const plan = renderPlan(profiles, target, flags, { replay, svgCount: target.el.querySelectorAll("svg").length });
        applyThemeTypography(plan.final, profiles, (image) => this.asset(image), target.target);
        plans.push(plan);
      }
    }
    this.themeRenderer.reconcile(plans, {
      partial, blocked: this.motionBlocked, scrolling: !!this.scrolling,
      suspended: this.suspended, hidden: document.hidden, background: this.backgroundView,
    });
    this.mcpAppBackground?.refresh(
      !!(this.summary.enabled || this.preview) &&
        [...this.decorations.values()].some(
          (decoration) =>
            decoration.target.target === "app.background" &&
            !!decoration.style?.background &&
            !decoration.closing,
        ),
    );
    const decorationsMs =
      Math.round(performance.now() - renderStarted) - discoveryMs;
    const releaseStarted = performance.now();
    this.releaseUnusedMedia();
    const mediaReleaseMs = Math.round(performance.now() - releaseStarted);
    // Page-wide upkeep (entry button, greeting, titlebar view) only changes with
    // the DOM, which always arrives as a full pass; interaction-only partial
    // passes skip it.
    const entryStarted = performance.now();
    if (!partial) this.panel.ensureEntry();
    const entryMs = Math.round(performance.now() - entryStarted);
    const greetingStarted = performance.now();
    if (!partial)
      this.greetingVisibility?.refresh(
        this.panel.runtimeSettings?.hideStartGreeting !== false,
      );
    const greetingMs = Math.round(performance.now() - greetingStarted);
    const backgroundStarted = performance.now();
    if (!partial) this.backgroundView?.refresh();
    this.renderTimings ??= [];
    this.renderTimings.push({
      startedAt: Date.now(),
      preview: !!this.preview,
      partial,
      targets: targets.length,
      discoveryMs,
      decorationsMs,
      mediaReleaseMs,
      entryMs,
      greetingMs,
      backgroundMs: Math.round(performance.now() - backgroundStarted),
      totalMs: Math.round(performance.now() - renderStarted),
    });
    if (this.renderTimings.length > 10) this.renderTimings.shift();
  }
  /** @param {Element} element */
  removeDecoration(element) {
    this.viewportObserver?.unobserve(element);
    this.resizeObserver?.unobserve(element);
    this.decorations.delete(element);
  }
  /** @param {Event} event */
  onScroll(event) {
    const now = performance.now();
    if (!this.scrolling) {
      this.scrolling = true;
      this.scrollStartedAt = now;
      if (this.replay) {
        clearTimeout(this.replayTimer);
        this.replayRemaining = Math.max(
          0,
          (this.replayDeadline || performance.now()) - performance.now(),
        );
      }
      for (const decoration of this.decorations.values())
        decoration.setScrollPaused(true, false);
    }
    const sidebar = sidebarForScroll(event?.target);
    if (sidebar)
      for (const decoration of this.decorations.values())
        if (pauseMediaForSidebarScroll(decoration.target, sidebar))
          decoration.setScrollPaused(true, true);
    // Continuous scrolling (streaming auto-scroll) never settles for 140ms.
    // Let one deferred render through per second so new messages get painted.
    if (
      this.scrollRenderPending &&
      now - (this.scrollStartedAt ?? now) >= SCROLL_MAX_WAIT_MS
    ) {
      this.scrollStartedAt = now;
      this.scrollRenderPending = false;
      this.scrollMaxWaitDue = true;
      this.render();
    }
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      this.scrolling = false;
      for (const decoration of this.decorations.values())
        decoration.setScrollPaused(false);
      if (this.scrollRenderPending) {
        this.scrollRenderPending = false;
        this.render();
      } else if (this.adapter?.messageViewportActive) {
        this.render();
      }
      if (this.replay) this.armReplay(/** @type {number} */ (this.replayRemaining));
    }, 140);
  }
  /** @param {string} op @param {Record<string, any>} [data] */
  async update(op, data) {
    const result = await this.request(op, data);
    this.summary = await this.request("list");
    this.render();
    return result;
  }
  status() {
    return {
      adapter: this.adapter.version,
      targets: (this.targets || []).map((t) => ({
        target: t.target,
        item: t.item,
        context: t.context,
      })),
      entry: !!this.panel?.entry.isConnected,
      enabled: this.summary.enabled,
      decorations: this.decorations.size,
    };
  }
  /**
   * @param {string} target
   * @param {string | null | undefined} item
   * @param {string} state "base" or a state flag name
   */
  replayTarget(target, item, state) {
    this.stopReplay();
    if (this.motionBlocked || this.suspended) return;
    const match = this.targets?.find(
      (candidate) =>
        candidate.target === target && (!item || candidate.item === item),
    );
    if (!match) return;
    const flags =
      state === "base"
        ? {}
        : state === "selectedHover"
          ? { selected: true, hover: true }
          : { [state]: true };
    this.replay = { element: match.el, flags };
    this.render([match], true);
    const decoration = this.decorations.get(match.el);
    decoration?.play(decoration.final?.motion, "enter", false);
    this.armReplay(playbackBudget(decoration?.final?.motion) + 80);
  }
  /** @param {number} milliseconds */
  armReplay(milliseconds) {
    this.replayRemaining = milliseconds;
    clearTimeout(this.replayTimer);
    if (this.scrolling) return;
    this.replayDeadline = performance.now() + milliseconds;
    this.replayTimer = setTimeout(() => this.stopReplay(), milliseconds);
  }
  stopReplay(render = true) {
    clearTimeout(this.replayTimer);
    this.replayRemaining = 0;
    this.replayDeadline = 0;
    // Without a replay, `element` is undefined and matches nothing below.
    const element = /** @type {Element} */ (this.replay?.element);
    const decoration = this.decorations.get(element);
    decoration?.cancel();
    this.replay = null;
    const target = this.targets?.find((target) => target.el === element);
    if (render && target?.el.isConnected) this.render([target], true);
    if (render) {
      const restored = this.decorations.get(element);
      restored?.cancel();
      if (restored?.closing) {
        restored.dispose();
        this.removeDecoration(element);
      } else if (restored?.activeMotion?.events?.idle?.length) {
        restored.play(restored.activeMotion, "idle", this.motionBlocked);
      }
    }
    if (render && this.panel?.editing && !this.panel.host.hidden)
      this.panel.render();
  }
  dispose() {
    this.stopReplay(false);
    if (this.disposed) return;
    this.disposed = true;
    this.request("transfer-cancel-owner").catch(() => {});
    clearInterval(this.timer);
    clearTimeout(this.scrollTimer);
    if (this.affectedFrame) cancelAnimationFrame(this.affectedFrame);
    this.viewportObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.events?.abort();
    this.observer?.disconnect();
    this.adapter.compatibility?.dispose();
    this.adapter.paintDiscovery?.dispose();
    this.localeObserver?.dispose();
    this.backgroundView?.dispose();
    const mcpCleanup = this.mcpAppBackground?.dispose();
    this.greetingVisibility?.dispose();
    this.backgroundInfo?.dispose();
    this.themeRenderer.clear();
    this.panel?.dispose();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error("연결이 종료되었습니다."));
    }
    this.pending.clear();
    this.mediaRepository.dispose();
    delete window.__coskin;
    return mcpCleanup;
  }
}
