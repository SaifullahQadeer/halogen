import { PadState, type PadMenuKey } from "./Gamepad";
import type { Action, Settings } from "./Settings";

/**
 * Keyboard + mouse input with rebindable actions and per-tick press
 * latching (a click shorter than one 60 Hz tick is never lost).
 */
export class Input {
  private down = new Set<string>();
  private latched = new Set<string>();
  private codeToActions = new Map<string, Action[]>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  locked = false;
  enabled = false;
  private lockTarget: HTMLElement;
  private lockListeners = new Set<(locked: boolean) => void>();
  private pressListeners = new Set<(action: Action) => void>();
  /** When set, the next key/mouse press is captured for rebinding. */
  captureNext: ((code: string) => void) | null = null;
  /** Dev-only: accept mouse input without pointer lock (automated testing). */
  bypassLock = false;
  /** Controller state (sticks, held buttons), refreshed by `pollPad()` once per frame. */
  readonly pad = new PadState();
  /**
   * Playing with a controller: input is live without pointer lock (a gamepad press cannot
   * request it). Behaves like a lock for listeners: `onLockChange` fires on enter/exit.
   */
  padPlay = false;
  /** Which device was used last: decides whether "deploy" grabs the mouse or just starts playing. */
  private lastDevice: "kbm" | "pad" = "kbm";
  private padLatched = new Set<Action>();
  private padShown = false;
  private menuListeners = new Set<(k: PadMenuKey) => void>();

  constructor(
    private readonly settings: Settings,
    target: HTMLElement,
  ) {
    this.lockTarget = target;
    this.rebuild();
    settings.onChange(() => this.rebuild());

    window.addEventListener("keydown", this.onKeyDown, { capture: true });
    window.addEventListener("keyup", this.onKeyUp, { capture: true });
    window.addEventListener("mousedown", this.onMouseDown);
    window.addEventListener("mouseup", this.onMouseUp);
    window.addEventListener("mousemove", this.onMouseMove);
    // Raw pointer updates (Chrome/Edge): delivered as the mouse reports instead of
    // batched to the next animation frame, so look input reaches the camera sooner.
    // mousemove stays the fallback; once raw updates arrive, mousemove is ignored.
    // pointerrawupdate is secure-context only: on a plain-http LAN page it never
    // fires, rawSeen stays false and mousemove carries the look input.
    window.addEventListener("pointerrawupdate", this.onRawMove as EventListener);
    window.addEventListener("wheel", this.onWheel, { passive: false });
    window.addEventListener("blur", () => this.releaseAll());
    window.addEventListener("contextmenu", (e) => {
      if (this.enabled || this.captureNext) e.preventDefault();
    });
    document.addEventListener("pointerlockchange", () => {
      this.locked = document.pointerLockElement === this.lockTarget;
      this.rawSeen = false; // re-detect: some browsers stop raw updates across lock changes
      if (!this.locked) this.releaseAll();
      for (const l of this.lockListeners) l(this.locked);
    });
  }

  private rebuild() {
    this.codeToActions.clear();
    for (const [action, code] of Object.entries(this.settings.data.bindings) as [Action, string][]) {
      if (!code) continue;
      const list = this.codeToActions.get(code) ?? [];
      list.push(action);
      this.codeToActions.set(code, list);
    }
  }

  onLockChange(l: (locked: boolean) => void) {
    this.lockListeners.add(l);
    return () => this.lockListeners.delete(l);
  }

  onPress(l: (action: Action) => void) {
    this.pressListeners.add(l);
    return () => this.pressListeners.delete(l);
  }

  /** Pointer locked, or playing on a controller. */
  get engaged(): boolean {
    return this.locked || this.padPlay;
  }

  get padPreferred(): boolean {
    return this.lastDevice === "pad" && this.pad.connected;
  }

  /** Controller menu navigation edges (D-pad / stick / A / B / Start). */
  onPadMenu(l: (k: PadMenuKey) => void) {
    this.menuListeners.add(l);
    return () => this.menuListeners.delete(l);
  }

  /** Read the controller once per frame and route presses (call before the game frame). */
  pollPad() {
    const d = this.settings.data;
    this.pad.poll({ deadzone: d.padDeadzone, sensitivity: d.padSensitivity });
    if (this.padShown !== this.pad.connected) {
      this.padShown = this.pad.connected;
      document.body.classList.toggle("has-pad", this.padShown);
    }
    if (!this.pad.connected) return;
    if (this.pad.takeActivity()) this.lastDevice = "pad";
    for (const k of this.pad.menu) for (const l of this.menuListeners) l(k);
    if (!this.enabled) return;
    for (const a of this.pad.pressed) {
      this.padLatched.add(a);
      for (const l of this.pressListeners) l(a);
    }
  }

  /** Start playing without pointer lock (controller). */
  enterPad() {
    if (this.padPlay) return;
    this.padPlay = true;
    for (const l of this.lockListeners) l(true);
  }

  async requestLock(): Promise<boolean> {
    if (this.padPlay) return true;
    if (this.padPreferred) {
      this.enterPad();
      return true;
    }
    if (this.locked) return true;
    try {
      // Raw (unaccelerated) mouse input where supported.
      await (this.lockTarget.requestPointerLock as (o?: unknown) => Promise<void> | void).call(this.lockTarget, {
        unadjustedMovement: true,
      });
    } catch {
      try {
        await this.lockTarget.requestPointerLock();
      } catch {
        return false;
      }
    }
    return true;
  }

  exitLock() {
    if (this.padPlay) {
      this.padPlay = false;
      this.releaseAll();
      for (const l of this.lockListeners) l(false);
    }
    if (document.pointerLockElement) document.exitPointerLock();
  }

  isDown(a: Action): boolean {
    const code = this.settings.data.bindings[a];
    return (!!code && this.down.has(code)) || (this.enabled && this.pad.held.has(a));
  }

  /** Down now, or pressed at any point since the last `endTick()`. */
  isActive(a: Action): boolean {
    const code = this.settings.data.bindings[a];
    return (!!code && (this.down.has(code) || this.latched.has(code))) || (this.enabled && (this.pad.held.has(a) || this.padLatched.has(a)));
  }

  endTick() {
    this.latched.clear();
    this.padLatched.clear();
  }

  consumeMouse(): [number, number] {
    const r: [number, number] = [this.mouseDX, this.mouseDY];
    this.mouseDX = 0;
    this.mouseDY = 0;
    return r;
  }

  consumeWheel(): number {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  releaseAll() {
    this.down.clear();
    this.latched.clear();
    this.padLatched.clear();
    this.mouseDX = this.mouseDY = 0;
  }

  private press(code: string, e: Event) {
    if (this.captureNext) {
      e.preventDefault();
      e.stopPropagation();
      const cb = this.captureNext;
      this.captureNext = null;
      cb(code);
      return;
    }
    this.lastDevice = "kbm";
    if (!this.enabled) return;
    const actions = this.codeToActions.get(code);
    if (!this.down.has(code)) {
      this.latched.add(code);
      if (actions) for (const a of actions) for (const l of this.pressListeners) l(a);
    }
    this.down.add(code);
    if (actions && (this.locked || this.bypassLock)) e.preventDefault();
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat && !this.captureNext) {
      if (this.enabled && this.codeToActions.has(e.code)) e.preventDefault();
      return;
    }
    if (this.captureNext && e.code === "Escape") {
      e.preventDefault();
      const cb = this.captureNext;
      this.captureNext = null;
      cb("");
      return;
    }
    // Tab must never move browser focus during play.
    if (this.enabled && e.code === "Tab") e.preventDefault();
    this.press(e.code, e);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.down.delete(e.code);
    if (this.enabled && this.codeToActions.has(e.code)) e.preventDefault();
  };

  private onMouseDown = (e: MouseEvent) => {
    this.lastDevice = "kbm";
    if (!this.captureNext && !this.locked && !this.bypassLock) return;
    this.press(`Mouse${e.button}`, e);
  };

  private onMouseUp = (e: MouseEvent) => {
    this.down.delete(`Mouse${e.button}`);
  };

  private rawSeen = false;
  private onRawMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    this.rawSeen = true;
    this.onMouseMove(e);
  };

  private onMouseMove = (e: MouseEvent) => {
    if (e.type === "mousemove" && this.rawSeen) return;
    if (!(this.locked || this.bypassLock) || !this.enabled) return;
    // Guard against rare browser spikes on pointer-lock transitions.
    const dx = Math.max(-500, Math.min(500, e.movementX));
    const dy = Math.max(-500, Math.min(500, e.movementY));
    this.mouseDX += dx;
    this.mouseDY += dy;
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.locked || !this.enabled) return;
    e.preventDefault();
    this.wheel += Math.sign(e.deltaY);
  };
}
