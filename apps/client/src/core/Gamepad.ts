import type { Action } from "./Settings";

/** Standard-mapping button indices (Xbox layout; PlayStation pads report the same order). */
const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, Back: 8, Start: 9, L3: 10, R3: 11, Up: 12, Down: 13, Left: 14, Right: 15 } as const;

/** Controller layout. Triggers are analog buttons; the sticks are handled separately. */
export const PAD_LAYOUT: { button: number; action: Action; label: string }[] = [
  { button: B.RT, action: "fire", label: "RT" },
  { button: B.LT, action: "ads", label: "LT" },
  { button: B.A, action: "jump", label: "A" },
  { button: B.B, action: "crouch", label: "B" },
  { button: B.X, action: "reload", label: "X" },
  { button: B.Y, action: "swap", label: "Y" },
  { button: B.LB, action: "sprint", label: "LB" },
  { button: B.L3, action: "sprint", label: "L3" },
  { button: B.RB, action: "fireMode", label: "RB" },
  { button: B.R3, action: "view", label: "R3" },
  { button: B.Left, action: "primary", label: "D-pad ←" },
  { button: B.Right, action: "secondary", label: "D-pad →" },
  { button: B.Up, action: "scoreboard", label: "D-pad ↑" },
  { button: B.Down, action: "view", label: "D-pad ↓" },
  { button: B.Back, action: "scoreboard", label: "View" },
];

export type PadMenuKey = "up" | "down" | "left" | "right" | "confirm" | "back" | "start";

export interface PadTuning {
  /** Stick dead zone (0..0.5). */
  deadzone: number;
  /** Look speed multiplier at full stick. */
  sensitivity: number;
}

/** Fully pushed right stick turns the view this fast (rad/s) at sensitivity 1. */
export const PAD_TURN_RATE = 3.4;

/**
 * Gamepad state, polled once per frame (the Gamepad API has no input events). Sticks are
 * reduced to a radial dead zone and a response curve; buttons become held/pressed sets keyed
 * by game action so they merge with the keyboard in `Input`.
 */
export class PadState {
  connected = false;
  /** Left stick, already shaped: x right, z forward (-1..1). */
  moveX = 0;
  moveZ = 0;
  /** Right stick, shaped: x right, y down (same signs as mouse deltas). */
  lookX = 0;
  lookY = 0;
  /** Actions held now. */
  readonly held = new Set<Action>();
  /** Set on any stick/button activity, cleared by `takeActivity()`. */
  private active = false;
  private prev: boolean[] = [];
  private menuPrev = new Set<PadMenuKey>();
  private index = -1;
  readonly pressed: Action[] = [];
  readonly menu: PadMenuKey[] = [];

  constructor() {
    window.addEventListener("gamepadconnected", (e) => {
      this.connected = true;
      this.index = (e as GamepadEvent).gamepad.index;
    });
    window.addEventListener("gamepaddisconnected", (e) => {
      if ((e as GamepadEvent).gamepad.index === this.index) this.reset();
    });
  }

  takeActivity(): boolean {
    const a = this.active;
    this.active = false;
    return a;
  }

  private reset() {
    this.connected = false;
    this.index = -1;
    this.moveX = this.moveZ = this.lookX = this.lookY = 0;
    this.held.clear();
    this.prev = [];
    this.menuPrev.clear();
  }

  private find(): Gamepad | null {
    if (typeof navigator.getGamepads !== "function") return null;
    const pads = navigator.getGamepads();
    const cur = this.index >= 0 ? pads[this.index] : null;
    if (cur?.connected) return cur;
    for (const p of pads) {
      if (p?.connected && p.mapping === "standard") {
        this.index = p.index;
        this.connected = true;
        return p;
      }
    }
    // A pad without the standard mapping still works for sticks and the first buttons.
    for (const p of pads) {
      if (p?.connected) {
        this.index = p.index;
        this.connected = true;
        return p;
      }
    }
    if (this.connected) this.reset();
    return null;
  }

  /** Radial dead zone and a gentle curve: fine aim near the centre, full speed at the rim. */
  private shape(x: number, y: number, dz: number, out: [number, number], curve: number) {
    const m = Math.hypot(x, y);
    if (m <= dz) {
      out[0] = out[1] = 0;
      return;
    }
    // Full output a little before the rim: worn sticks and diagonals rarely reach 1.0.
    const t = Math.min(1, (m - dz) / (0.94 - dz));
    const k = Math.pow(t, curve) / m;
    out[0] = x * k;
    out[1] = y * k;
  }

  private readonly tmp: [number, number] = [0, 0];

  /** Read the pad. Fills `pressed` (new action presses this poll) and `menu` (menu navigation edges). */
  poll(tuning: PadTuning) {
    this.pressed.length = 0;
    this.menu.length = 0;
    const pad = this.find();
    if (!pad) return;
    const ax = pad.axes;
    const dz = Math.max(0.05, Math.min(0.5, tuning.deadzone));
    this.shape(ax[0] ?? 0, ax[1] ?? 0, dz, this.tmp, 1);
    this.moveX = this.tmp[0];
    this.moveZ = -this.tmp[1];
    this.shape(ax[2] ?? 0, ax[3] ?? 0, dz, this.tmp, 1.7);
    this.lookX = this.tmp[0];
    this.lookY = this.tmp[1];
    if (this.moveX !== 0 || this.moveZ !== 0 || this.lookX !== 0 || this.lookY !== 0) this.active = true;

    const down = (i: number) => {
      const b = pad.buttons[i];
      if (!b) return false;
      // Triggers are analog: a light squeeze already counts.
      return i === B.LT || i === B.RT ? b.value > 0.3 : b.pressed;
    };
    const now: boolean[] = [];
    for (let i = 0; i < 17; i++) now[i] = down(i);
    for (let i = 0; i < now.length; i++) if (now[i] && !this.prev[i]) this.active = true;

    // Game actions: held while any mapped button is down; `pressed` carries the rising edges.
    const wasHeld = new Set(this.held);
    this.held.clear();
    for (const m of PAD_LAYOUT) if (now[m.button]) this.held.add(m.action);
    for (const a of this.held) if (!wasHeld.has(a)) this.pressed.push(a);

    // Menu navigation edges (D-pad / left stick, A / B / Start).
    const keys = new Set<PadMenuKey>();
    if (now[B.Up] || this.moveZ > 0.6) keys.add("up");
    if (now[B.Down] || this.moveZ < -0.6) keys.add("down");
    if (now[B.Left] || this.moveX < -0.6) keys.add("left");
    if (now[B.Right] || this.moveX > 0.6) keys.add("right");
    if (now[B.A]) keys.add("confirm");
    if (now[B.B]) keys.add("back");
    if (now[B.Start]) keys.add("start");
    for (const k of keys) if (!this.menuPrev.has(k)) this.menu.push(k);
    this.menuPrev = keys;
    this.prev = now;
  }
}
