// @ts-check
import { Decoration } from "./layers.js";

/** @typedef {ConstructorParameters<typeof Decoration>[0]} DecorationTarget */
/** @typedef {ConstructorParameters<typeof Decoration>[1]} DecorationAsset */
/** @typedef {import("./render-plan.js").RenderPlan<DecorationTarget>} DecorationPlan */
/**
 * A decoration plus the transition state this manager keeps on it.
 * @typedef {Decoration & {
 *   closing?: boolean,
 *   closingTimer?: ReturnType<typeof setTimeout>,
 *   final?: import("../core/contracts.ts").ThemeState,
 *   activeMotion?: import("../core/contracts.ts").Motion | null,
 *   serialized?: string | null,
 * }} ManagedDecoration
 */
/**
 * @typedef {object} DecorationManagerOptions
 * @property {Map<Element, ManagedDecoration>} [decorations]
 * @property {DecorationAsset} asset
 * @property {(element: Element) => void} [observe]
 * @property {(element: Element) => void} [unobserve]
 * @property {(target: DecorationTarget, asset: DecorationAsset) => Decoration} [create]
 */
/**
 * @typedef {object} ReconcileState
 * @property {boolean} partial
 * @property {boolean} blocked
 * @property {boolean} scrolling
 * @property {boolean} suspended
 * @property {boolean} hidden
 * @property {{ active?: boolean, background?: unknown } | null} [background]
 */

// Owns decorations, observation and transition timers. It does not discover application DOM or load media.
export class DecorationManager {
  /** @param {DecorationManagerOptions} options */
  constructor({ decorations = new Map(), asset, observe, unobserve, create = (target, source) => new Decoration(target, source) }) {
    this.decorations = decorations;
    this.asset = asset;
    this.observe = observe;
    this.unobserve = unobserve;
    this.create = create;
  }
  /** @param {Element} element */
  remove(element, dispose = true) {
    const decoration = this.decorations.get(element);
    if (dispose) decoration?.dispose();
    this.unobserve?.(element);
    this.decorations.delete(element);
  }
  clear() { for (const element of [...this.decorations.keys()]) this.remove(element); }
  /**
   * @param {DecorationPlan[]} plans
   * @param {ReconcileState} state
   */
  reconcile(plans, { partial, blocked, scrolling, suspended, hidden, background }) {
    /** @type {Set<Element>} */
    const live = new Set();
    for (const plan of plans) {
      const { target, final, flags, active, activeMotion } = plan;
      const element = target.el;
      live.add(element);
      /** @type {ManagedDecoration | null | undefined} */
      let decoration = this.decorations.get(element);
      // The app can replace a host's children while the host itself stays (Codex
      // mounting into #root right after a reload). A decoration whose layers were
      // removed that way still looks alive here, so it is rebuilt.
      if (decoration?.root && decoration.root.parentElement !== element) {
        this.remove(element);
        decoration = null;
      }
      if (decoration && (decoration.target.item !== target.item || decoration.target.target !== target.target)) {
        this.remove(element);
        decoration = null;
      }
      if (!plan.decorated) {
        if (decoration) {
          if (!decoration.closing && !scrolling && !blocked && !suspended && decoration.activeMotion?.events?.exit?.length && !decoration.hidden) {
            decoration.closing = true;
            const duration = decoration.transition({}, { mode: "none" }, decoration.activeMotion, false);
            decoration.final = final;
            decoration.activeMotion = { mode: "none" };
            decoration.closingTimer = setTimeout(() => {
              if (/** @type {ManagedDecoration} */ (decoration).closing && this.decorations.get(element) === decoration) this.remove(element);
            }, duration);
          } else if (!decoration.closing || blocked || suspended || decoration.hidden) this.remove(element);
        }
        continue;
      }
      if (!decoration) {
        decoration = this.create(target, this.asset);
        this.decorations.set(element, decoration);
        this.observe?.(element);
      }
      if (decoration.closing) {
        clearTimeout(decoration.closingTimer);
        decoration.closing = false;
        decoration.serialized = null;
      }
      const serialized = JSON.stringify([final, blocked, !!active]);
      if (decoration.serialized !== serialized) {
        decoration.transition(final.style, activeMotion, decoration.activeMotion, blocked || scrolling);
        decoration.final = final;
        decoration.activeMotion = activeMotion;
        decoration.serialized = serialized;
      }
      if (!partial && target.paintSources) decoration.position();
      decoration.setScrollPaused(scrolling);
      decoration.setPlaying(!suspended && !blocked && (!background?.active || decoration === background.background) && !flags.disabled);
      if (hidden || decoration.hidden || blocked) decoration.cancel();
    }
    for (const element of this.decorations.keys())
      if ((!partial && !live.has(element)) || !element.isConnected) this.remove(element);
  }
}
