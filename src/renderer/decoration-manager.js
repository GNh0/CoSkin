import { Decoration } from "./layers.js";

// Owns decorations, observation and transition timers. It does not discover application DOM or load media.
export class DecorationManager {
  constructor({ decorations = new Map(), asset, observe, unobserve, create = (target, source) => new Decoration(target, source) }) {
    this.decorations = decorations;
    this.asset = asset;
    this.observe = observe;
    this.unobserve = unobserve;
    this.create = create;
  }
  remove(element, dispose = true) {
    const decoration = this.decorations.get(element);
    if (dispose) decoration?.dispose();
    this.unobserve?.(element);
    this.decorations.delete(element);
  }
  clear() { for (const element of [...this.decorations.keys()]) this.remove(element); }
  reconcile(plans, { partial, blocked, scrolling, suspended, hidden, background }) {
    const live = new Set();
    for (const plan of plans) {
      const { target, final, flags, active, activeMotion } = plan;
      const element = target.el;
      live.add(element);
      let decoration = this.decorations.get(element);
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
              if (decoration.closing && this.decorations.get(element) === decoration) this.remove(element);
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
