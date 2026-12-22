/**
 * Mode / Action Plugin Registry.
 * Any new interactive mode lives in its own file under /modes/ and implements:
 * {
 *   id: string,
 *   name: string,
 *   icon?: string,
 *   hint?: string,
 *   init?(ctx): void,
 *   activate?(ctx): void,
 *   deactivate?(ctx): void,
 *   onFrame?(frameState, ctx): void,
 *   onGesture?(type, detail, ctx): void,
 *   onResize?(width, height, ctx): void,
 *   dispose?(ctx): void,
 * }
 */
export class ModeRegistry {
  constructor({ containerEl, extrasEl, videoEl, notify }) {
    this.containerEl = containerEl;
    this.extrasEl = extrasEl;
    this.videoEl = videoEl || null;
    this.notify = notify || (() => {});
    this.modes = new Map();
    this.activeMode = null;
    this.onChangeCallbacks = [];
  }

  createContext() {
    return {
      container: this.containerEl,
      extras: this.extrasEl,
      video: this.videoEl,
      notify: this.notify,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  }

  register(mode) {
    if (!mode || !mode.id) {
      throw new Error("Each mode must have a unique `id`.");
    }
    if (this.modes.has(mode.id)) {
      console.warn(`Mode "${mode.id}" is already registered and will be overwritten.`);
    }
    this.modes.set(mode.id, mode);
    if (typeof mode.init === "function") {
      mode.init(this.createContext());
    }
    return this;
  }

  getAll() {
    return Array.from(this.modes.values());
  }

  getActive() {
    return this.activeMode;
  }

  onChange(cb) {
    this.onChangeCallbacks.push(cb);
  }

  switchTo(modeId) {
    const next = this.modes.get(modeId);
    if (!next) return false;
    if (this.activeMode?.id === next.id) return true;

    const ctx = this.createContext();

    if (this.activeMode && typeof this.activeMode.deactivate === "function") {
      this.activeMode.deactivate(ctx);
    }

    this.containerEl.innerHTML = "";
    this.extrasEl.innerHTML = "";

    this.activeMode = next;
    if (typeof next.activate === "function") {
      next.activate(ctx);
    }
    if (typeof next.onResize === "function") {
      next.onResize(window.innerWidth, window.innerHeight, ctx);
    }

    for (const cb of this.onChangeCallbacks) {
      cb(next);
    }
    return true;
  }

  handleFrame(frameState) {
    if (this.activeMode && typeof this.activeMode.onFrame === "function") {
      this.activeMode.onFrame(frameState, this.createContext());
    }
  }

  handleGesture(type, detail) {
    if (this.activeMode && typeof this.activeMode.onGesture === "function") {
      this.activeMode.onGesture(type, detail, this.createContext());
    }
  }

  handleResize(width, height) {
    if (this.activeMode && typeof this.activeMode.onResize === "function") {
      this.activeMode.onResize(width, height, this.createContext());
    }
  }
}
